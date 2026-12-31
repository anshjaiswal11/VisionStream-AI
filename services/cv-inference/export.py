"""Export to a private experiment folder, then check the served detector."""

import argparse
import json
from pathlib import Path
import shutil
import tempfile

import cv2
import numpy as np
from detector import Detector


def parity(weights, graph, paths):
    from torch_backend import TorchDetector

    runtime = Detector(graph)
    baseline = TorchDetector(weights, 4, runtime.size)
    if baseline.names != runtime.names:
        raise ValueError('Class metadata changed on export')
    deviations, detections = [], 0
    for path in paths:
        image = cv2.imread(str(path))
        if image is None:
            raise ValueError(f'Invalid image: {path}')
        x, offset, dims = runtime.preprocess(image)
        a, b = baseline.forward(x), runtime.forward(x)
        np.testing.assert_allclose(a[:, :4], b[:, :4], atol=0.02, rtol=1e-4)
        np.testing.assert_allclose(a[:, 4:], b[:, 4:], atol=1e-4, rtol=1e-4)
        deviations.append(float(abs(a[:, 4:] - b[:, 4:]).max()))
        left, right = [runtime.postprocess(y, offset, dims, 0.35) for y in (a, b)]
        if len(left) != len(right):
            raise ValueError(f'Post-NMS count changed on {path.name}')
        for first, second in zip(left, right):
            if first['label'] != second['label']:
                raise ValueError('Post-NMS labels differ')
            np.testing.assert_allclose(
                first['box'] + [first['score']], second['box'] + [second['score']], atol=0.0002
            )
        detections += len(left)
    return dict(
        size=runtime.size,
        labels=list(runtime.names.values()),
        images=[p.name for p in paths],
        detections=detections,
        max_score_delta=max(deviations),
    )


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--model', type=Path, default=Path(__file__).parent / 'models/yolo11n.pt')
    p.add_argument('--out', type=Path, default=Path('runs/export/yolo11n.onnx'))
    p.add_argument('--check', type=Path, help='Validate an existing graph instead of exporting')
    p.add_argument('--size', type=int, default=640)
    p.add_argument('--images', nargs='+', type=Path, default=[Path('tests/traffic.jpg')])
    p.add_argument('--report', type=Path)
    args = p.parse_args()
    graph = args.check or args.out
    if not args.check:
        from ultralytics import YOLO

        if graph.exists():
            p.error('Refusing to overwrite an existing graph. Choose a new --out or use --check.')
        if not args.model.exists() and args.model.name == 'yolo11n.pt':
            args.model.parent.mkdir(parents=True, exist_ok=True)
            args.model = Path(YOLO(str(args.model)).ckpt_path)
        graph.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory() as folder:
            checkpoint = shutil.copyfile(args.model, Path(folder) / args.model.name)
            result = YOLO(checkpoint).export(
                format='onnx', imgsz=args.size, opset=17, simplify=False, dynamic=False
            )
            shutil.copyfile(result, graph)
    result = parity(args.model, graph, args.images)
    print(result)
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(result, indent=2))
