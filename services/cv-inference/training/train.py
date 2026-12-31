"""Fine-tune, validate and export an Ultralytics detection checkpoint."""
import argparse
import json
from pathlib import Path
import yaml
import ultralytics
from ultralytics import YOLO


def train(args):
    data = Path(args.dataset).resolve()
    project = Path(args.out).resolve()
    project.mkdir(parents=True, exist_ok=True)
    if data.is_dir():
        # A local copy of COCO8 uses the package's canonical label order.
        template = Path(ultralytics.__file__).parent / 'cfg/datasets/coco8.yaml'
        config = yaml.safe_load(template.read_text(encoding='utf8'))
        config.update(path=data.as_posix())
        config.pop('download', None)
        data = project / 'local.yaml'
        data.write_text(yaml.safe_dump(config))
    model = YOLO(args.model)
    model.train(data=str(data), epochs=args.epochs, imgsz=args.size, batch=args.batch,
                device=args.device, workers=0, seed=42, plots=False, amp=False,
                project=str(project), name='finetune', freeze=args.freeze)
    best = YOLO(model.trainer.best)
    result = best.val(data=str(data), imgsz=args.size, batch=args.batch, workers=0,
                      device=args.device, plots=False, project=str(project), name='evaluation')
    metrics = dict(precision=result.box.mp, recall=result.box.mr,
                   mAP50=result.box.map50, mAP50_95=result.box.map)
    best.export(format='onnx', imgsz=args.size, opset=17, simplify=False, dynamic=False)
    report = model.trainer.save_dir / 'metrics.json'
    report.write_text(json.dumps(metrics, indent=2))
    print(report, metrics)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--dataset', default='datasets/coco8')
    parser.add_argument('--out', default='runs')
    parser.add_argument('--model', default='services/cv-inference/models/yolo11n.pt')
    parser.add_argument('--epochs', type=int, default=2)
    parser.add_argument('--freeze', type=int, default=10)
    parser.add_argument('--size', type=int, default=640)
    parser.add_argument('--batch', type=int, default=4)
    parser.add_argument('--device', default='cpu')
    train(parser.parse_args())
