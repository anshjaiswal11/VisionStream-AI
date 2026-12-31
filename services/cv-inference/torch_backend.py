"""Optional CPU baseline. Reuse detector preprocessing and NMS exactly."""

import torch
from ultralytics import YOLO
from detector import Detector


class TorchDetector(Detector):
    def __init__(self, path, threads, size):
        torch.set_num_threads(threads)
        self.model = YOLO(str(path)).model.cpu().float().eval().fuse(verbose=False)
        self.size = size
        self.names = self.model.names

    @torch.inference_mode()
    def forward(self, blob):
        y = self.model(torch.from_numpy(blob))
        if isinstance(y, tuple):
            y = y[0]
        return y[0].numpy().T
