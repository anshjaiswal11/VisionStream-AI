"""Fine-tune, validate and export. Command line values override the YAML preset."""

import argparse
import json
import time
from pathlib import Path
import yaml
import ultralytics
from ultralytics import YOLO
from experiment import provenance, fingerprint
from dataset import audit, names_at, portable_config


def train(args):
    data = Path(args.dataset).resolve()
    project = Path(args.out).resolve()
    project.mkdir(parents=True, exist_ok=True)
    if not data.exists():
        raise ValueError(f'Missing dataset: {data}')
    if data.is_dir():
        if (data / 'classes.txt').exists():
            raise ValueError('For custom datasets pass the audited YAML file, not the folder')
        template = Path(ultralytics.__file__).parent / 'cfg/datasets/coco8.yaml'
        config = yaml.safe_load(template.read_text(encoding='utf8'))
        config.update(path=data.as_posix())
        config.pop('download', None)
        dataset_hash = fingerprint_tree(data)
        data = project / 'local.yaml'
        data.write_text(yaml.safe_dump(config))
    else:
        config = yaml.safe_load(data.read_text())
        if (data.parent / 'manifest.json').exists() and not (data.parent / 'classes.txt').is_file():
            raise ValueError('The manifest dataset is missing classes.txt')
        if (data.parent / 'classes.txt').exists():
            checked = audit(data.parent)
            dataset_hash = checked['fingerprint']
            if config != portable_config(checked['counts'], names_at(data.parent)):
                raise ValueError('Use the portable YAML produced by audit for this dataset')
        else:
            dataset_hash = fingerprint_tree(data.parent)
    model = YOLO(args.resume or args.model)
    checkpoint = Path(model.ckpt_path)
    report = dict(
        **provenance(),
        dataset_sha256=dataset_hash,
        checkpoint=checkpoint.name,
        checkpoint_sha256=fingerprint(checkpoint),
        config=vars(args),
    )
    start = time.perf_counter()
    model.train(
        data=str(data),
        epochs=args.epochs,
        imgsz=args.size,
        batch=args.batch,
        device=args.device,
        workers=args.workers,
        seed=args.seed,
        plots=True,
        amp=False,
        project=str(project),
        name=args.name,
        freeze=args.freeze,
        patience=args.patience,
        resume=bool(args.resume),
    )
    report['train_seconds'] = time.perf_counter() - start
    best = YOLO(model.trainer.best)
    run = model.trainer.save_dir
    result = best.val(
        data=str(data),
        imgsz=args.size,
        batch=args.batch,
        workers=args.workers,
        device=args.device,
        plots=True,
        project=str(run),
        name='evaluation',
    )
    metrics = dict(
        precision=result.box.mp, recall=result.box.mr, mAP50=result.box.map50, mAP50_95=result.box.map
    )
    exported = best.export(format='onnx', imgsz=args.size, opset=17, simplify=False, dynamic=False)
    report.update(
        weights_sha256=fingerprint(model.trainer.best),
        onnx_sha256=fingerprint(exported),
        total_seconds=time.perf_counter() - start,
        validation=metrics,
    )
    (run / 'metrics.json').write_text(json.dumps(metrics, indent=2, default=float))
    (run / 'experiment.json').write_text(json.dumps(report, indent=2, default=float))
    print(run, metrics)


def fingerprint_tree(root):
    from hashlib import sha256

    digest = sha256()
    for path in sorted(root.rglob('*')):
        if path.suffix.lower() in {'.jpg', '.jpeg', '.png', '.txt', '.yaml', '.webp'}:
            digest.update((path.relative_to(root).as_posix() + fingerprint(path)).encode())
    return digest.hexdigest()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--config')
    parser.add_argument('--dataset', default='datasets/coco8')
    parser.add_argument('--out', default='runs')
    parser.add_argument('--name', default='finetune')
    parser.add_argument('--model', '--checkpoint', default='services/cv-inference/models/yolo11n.pt')
    parser.add_argument('--resume', help='Path to an unfinished run’s last.pt')
    for key, value in dict(epochs=2, freeze=10, size=640, batch=4, workers=0, seed=42, patience=100).items():
        parser.add_argument('--' + key, type=int, default=value)
    parser.add_argument('--device', default='cpu')
    preset = parser.parse_known_args()[0].config
    if preset:
        parser.set_defaults(**yaml.safe_load(Path(preset).read_text()))
    train(parser.parse_args())
