"""Optional static QDQ quantization. Never fall back to evaluation images."""

import argparse
import json
from pathlib import Path
import cv2
from detector import Detector


def calibrate(model, folder, target, limit=64):
    from onnxruntime.quantization import CalibrationDataReader, quantize_static, QuantType, QuantFormat

    if target.exists() or target.suffix != '.onnx':
        raise ValueError('Choose a new .onnx output file')
    source = Detector(model)
    manifest = json.loads((folder / 'manifest.json').read_text())['items']
    paths = sorted(
        p
        for p in (folder / 'images/train').iterdir()
        if manifest.get('train/' + p.stem, {}).get('status') in ('reviewed', 'dataset')
        and p.suffix.lower() in ('.jpg', '.jpeg', '.webp', '.png')
    )[:limit]
    if not paths or limit < 1:
        raise ValueError('No eligible training images for calibration')

    class TrainingReader(CalibrationDataReader):
        def __init__(self):
            self.data = iter(paths)

        def get_next(self):
            path = next(self.data, None)
            if not path:
                return None
            blob, _, _ = source.preprocess(cv2.imread(str(path)))
            return {source.input.name: blob}

    target.parent.mkdir(parents=True, exist_ok=True)
    quantize_static(
        str(model),
        str(target),
        TrainingReader(),
        quant_format=QuantFormat.QDQ,
        activation_type=QuantType.QInt8,
        weight_type=QuantType.QInt8,
        per_channel=True,
        op_types_to_quantize=['Conv'],
    )
    quant = Detector(target)
    if quant.names != source.names or quant.size != source.size:
        raise ValueError('INT8 metadata changed')
    quant.detect(cv2.imread(str(paths[0])))
    target.with_suffix('.json').write_text(
        json.dumps(
            dict(
                provider=quant.session.get_providers(),
                calibration_split='train',
                samples=[p.name for p in paths],
            ),
            indent=2,
        )
    )


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('model', type=Path)
    parser.add_argument('folder', type=Path)
    parser.add_argument('target', type=Path)
    parser.add_argument('--limit', type=int, default=64)
    args = parser.parse_args()
    try:
        from training.dataset import audit

        audit(args.folder)
        calibrate(args.model, args.folder, args.target, args.limit)
    except Exception as exc:
        parser.error(f'INT8 unavailable: {exc}. Keep the FP32 graph.')
