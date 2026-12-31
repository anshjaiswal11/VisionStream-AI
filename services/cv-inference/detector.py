"""CPU inference for static, raw YOLO11 detection exports."""
import ast
import os
import time
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort


class Detector:
    def __init__(self, model=None):
        path = model or os.getenv('MODEL_PATH', Path(__file__).parent / 'models/yolo11n.onnx')
        options = ort.SessionOptions()
        options.intra_op_num_threads = int(os.getenv('ORT_THREADS', 4))
        self.session = ort.InferenceSession(str(path), options, providers=['CPUExecutionProvider'])
        self.input = self.session.get_inputs()[0]
        self.size = self.input.shape[-1]
        self.names = ast.literal_eval(self.session.get_modelmeta().custom_metadata_map['names'])
        if self.input.shape != [1, 3, self.size, self.size] or not isinstance(self.size, int):
            raise ValueError('Expected a static square YOLO export')

    def preprocess(self, image):
        h, w = image.shape[:2]
        scale = self.size / max(h, w)
        width, height = round(w * scale), round(h * scale)
        x, y = (self.size - width) // 2, (self.size - height) // 2
        padded = np.full((self.size, self.size, 3), 114, np.uint8)
        padded[y:y+height, x:x+width] = cv2.resize(image, (width, height))
        blob = cv2.dnn.blobFromImage(padded, 1/255, swapRB=True)
        return blob, np.array([x, y, x, y]), np.array([width, height, width, height])

    def detect(self, image, threshold=0.35):
        start = time.perf_counter()
        blob, offset, dimensions = self.preprocess(image)
        raw = self.session.run(None, {self.input.name: blob})[0][0].T
        scores = raw[:, 4:].max(axis=1)
        keep = scores >= threshold
        classes = raw[keep, 4:].argmax(axis=1)
        scores = scores[keep]
        xywh = raw[keep, :4].copy()
        xywh[:, :2] -= xywh[:, 2:] / 2
        indices = cv2.dnn.NMSBoxesBatched(xywh.tolist(), scores.tolist(),
                                           classes.tolist(), threshold, 0.45)
        boxes = []
        for idx in indices[:100]:
            x, y, w, h = xywh[idx]
            coords = (([x, y, x+w, y+h] - offset) / dimensions).clip(0, 1)
            if coords[2] > coords[0] and coords[3] > coords[1]:
                boxes.append(dict(label=self.names[int(classes[idx])], score=round(float(scores[idx]), 4),
                                  box=coords.round(5).tolist()))
        return dict(boxes=boxes, latency=round((time.perf_counter()-start)*1000, 2))


def frames(path, detector, rate=4, confidence=0.35):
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
