"""CPU inference for static, raw YOLO11 detection exports."""
import ast
import os
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort

DEFAULT_CUTOFF = 0.35
REPLAY_CUTOFF = 0.40


class Detector:
    def __init__(self, model=None, threads=None):
        path = model or os.getenv('MODEL_PATH', Path(__file__).parent / 'models/yolo11n.onnx')
        options = ort.SessionOptions()
        options.intra_op_num_threads = threads or int(os.getenv('ORT_THREADS', 4))
        try:
            self.session = ort.InferenceSession(str(path), options, providers=['CPUExecutionProvider'])
            labels = self.session.get_modelmeta().custom_metadata_map['names']
            self.names = ast.literal_eval(labels)
        except Exception as exc:
            raise ValueError(f'Cannot load a YOLO graph with names: {path} ({exc})') from exc
        self.input = self.session.get_inputs()[0]
        self.size = self.input.shape[-1]
        if (self.input.shape != [1, 3, self.size, self.size] or not isinstance(self.size, int)
                or self.input.type != 'tensor(float)' or len(self.session.get_inputs()) != 1):
            raise ValueError('Expected a static square YOLO export')
        outputs = self.session.get_outputs()
        if (not isinstance(self.names, dict) or set(self.names) != set(range(len(self.names)))
                or not self.names or len(set(self.names.values())) != len(self.names)
                or len(outputs) != 1 or len(outputs[0].shape) != 3
                or outputs[0].shape[:2] != [1, 4+len(self.names)]):
            raise ValueError('Expected raw YOLO output [1,4+classes,anchors] and indexed class names')

    def preprocess(self, image):
        h, w = image.shape[:2]
        scale = self.size / max(h, w)
        width, height = max(1, round(w * scale)), max(1, round(h * scale))
        x, y = (self.size - width) // 2, (self.size - height) // 2
        padded = np.full((self.size, self.size, 3), 114, np.uint8)
        padded[y:y+height, x:x+width] = cv2.resize(image, (width, height))
        blob = cv2.dnn.blobFromImage(padded, 1/255, swapRB=True)
        return blob, np.array([x, y, x, y]), np.array([width, height, width, height])

    def forward(self, blob):
        return self.session.run(None, {self.input.name: blob})[0][0].T

    def postprocess(self, raw, offset, dimensions, threshold):
        scores = raw[:, 4:].max(axis=1)
        keep = scores >= threshold
        classes = raw[keep, 4:].argmax(axis=1)
        scores = scores[keep]
        xywh = raw[keep, :4].copy()
        xywh[:, :2] -= xywh[:, 2:] / 2
        # Already filtered inclusively. OpenCV would otherwise drop exact ties.
        indices = cv2.dnn.NMSBoxesBatched(xywh.tolist(), scores.tolist(),
                                           classes.tolist(), 0.0, 0.45)
        boxes = []
        for idx in indices[:100]:
            x, y, w, h = xywh[idx]
            coords = (([x, y, x+w, y+h] - offset) / dimensions).clip(0, 1)
            if coords[2] > coords[0] and coords[3] > coords[1]:
                boxes.append(dict(label=self.names[int(classes[idx])], score=round(float(scores[idx]), 4),
                                  box=coords.round(5).tolist()))
        return boxes

    def detect(self, image, threshold=DEFAULT_CUTOFF):
        start = time.perf_counter()
        blob, offset, dimensions = self.preprocess(image)
        boxes = self.postprocess(self.forward(blob), offset, dimensions, threshold)
        return dict(boxes=boxes, latency=round((time.perf_counter()-start)*1000, 2))


def frames(path, detector, rate=4, confidence=DEFAULT_CUTOFF):
    capture = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG)
    try:
        fps = capture.get(cv2.CAP_PROP_FPS)
        count = capture.get(cv2.CAP_PROP_FRAME_COUNT)
        if not capture.isOpened() or not 0 < fps <= 240 or count < 1:
            raise ValueError('Unsupported or corrupt video')
        if count / fps > 120 or capture.get(3) * capture.get(4) > 8_500_000:
            raise ValueError('Video exceeds 120 seconds or 4K resolution')
        at = 0
        for i in range(min(round(count), round(fps * 120))):
            if not capture.grab():
                raise ValueError('Incomplete video')
            if i / fps >= at:
                ok, frame = capture.retrieve()
                if not ok:
                    raise ValueError('Frame could not be decoded')
                yield dict(time=round(i/fps, 3), **detector.detect(frame, confidence))
                at += 1/rate
    finally:
        capture.release()
