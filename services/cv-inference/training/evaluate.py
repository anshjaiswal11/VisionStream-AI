"""Evaluate arbitrary YOLO label orders against the same audited examples."""

import argparse
import json
from pathlib import Path
import sys

import cv2
import numpy as np
from pycocotools.coco import COCO
from pycocotools.cocoeval import COCOeval
import matplotlib.pyplot as plt

from dataset import audit, names_at, images
from experiment import provenance, fingerprint

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from detector import Detector


def xywh(box, width, height):
    x, y, r, b = box
    return [x * width, y * height, (r - x) * width, (b - y) * height]


def iou(a, b):
    x, y, w, h = a
    u, v, s, t = b
    intersection = max(0, min(x + w, u + s) - max(x, u)) * max(0, min(y + h, v + t) - max(y, v))
    return intersection / max(1e-12, w * h + s * t - intersection)


def confusion(truth, predictions, matrix, image_id):
    # Greedy, class-independent match to expose wrong-class detections.
    remaining = list(truth)
    errors = []
    for p in predictions:
        if p['score'] < 0.35:
            continue
        best = max(remaining, key=lambda g: iou(g['bbox'], p['bbox']), default=None)
        label = -1
        if best and iou(best['bbox'], p['bbox']) >= 0.5:
            label = best['category_id']
            remaining.remove(best)
        matrix[label, p['category_id']] += 1
        if label != p['category_id']:
            errors.append(
                dict(
                    image=image_id, actual=label, predicted=p['category_id'], score=p['score'], box=p['bbox']
                )
            )
    for g in remaining:
        matrix[g['category_id'], -1] += 1
        errors.append(dict(image=image_id, actual=g['category_id'], predicted=-1, box=g['bbox']))
    return errors


def evaluate(folder, split, model, out):
    names = names_at(folder)
    if not set(names).issubset(model.names.values()):
        raise ValueError('Model is missing target labels: ' + str(set(names) - set(model.names.values())))
    out.mkdir(parents=True, exist_ok=True)
    gt = COCO()
    entries, annotations, results, errors = [], [], [], []
    matrix = np.zeros((len(names) + 1,) * 2, dtype=int)
    for i, path in enumerate(images(folder / 'images' / split), 1):
        image = cv2.imread(str(path))
        h, w = image.shape[:2]
        entries.append(dict(id=i, width=w, height=h, file_name=path.name))
        targets, predicted = [], []
        for row in (folder / 'labels' / split / (path.stem + '.txt')).read_text().splitlines():
            label, x, y, a, b = map(float, row.split())
            box = [(x - a / 2) * w, (y - b / 2) * h, a * w, b * h]
            item = dict(
                image_id=i,
                id=len(annotations) + 1,
                category_id=int(label),
                bbox=box,
                area=box[2] * box[3],
                iscrowd=0,
            )
            targets.append(item)
            annotations.append(item)
        for obj in model.detect(image, 0.001)['boxes']:
            if obj['label'] in names:
                predicted.append(
                    dict(
                        image_id=i,
                        category_id=names.index(obj['label']),
                        bbox=xywh(obj['box'], w, h),
                        score=obj['score'],
                    )
                )
        results.extend(predicted)
        errors.extend(confusion(targets, predicted, matrix, path.name))
    if not entries or not annotations:
        raise ValueError('Evaluation needs a labelled, non-empty split')
    gt.dataset = dict(
        images=entries,
        categories=[dict(id=i, name=n) for i, n in enumerate(names)],
        annotations=annotations,
        info={},
    )
    gt.createIndex()
    if results:
        dt = gt.loadRes(results)
    else:
        dt = COCO()
        dt.dataset = dict(gt.dataset, annotations=[])
        dt.createIndex()
    ev = COCOeval(gt, dt, 'bbox')
    ev.evaluate()
    ev.accumulate()
    ev.summarize()
    pr = ev.eval['precision'][:, :, :, 0, -1]
    per_class = {}
    fig, ax = plt.subplots()
    for i, name in enumerate(names):
        valid = pr[:, :, i]
        valid = valid[valid >= 0]

        def average(values):
            values = values[values >= 0]
            return float(values.mean()) if values.size else None

        tp = int(matrix[i, i])
        per_class[name] = dict(
            mAP50_95=average(valid),
            mAP50=average(pr[0, :, i]),
            precision=tp / max(1, int(matrix[:, i].sum())),
            recall=tp / max(1, int(matrix[i, :].sum())),
            support=int(matrix[i, :].sum()),
        )
        if valid.size:
            ax.plot(ev.params.recThrs, pr[0, :, i], label=name)
    ax.set(xlabel='Recall', ylabel='Precision', title='IoU 0.50 · ' + split)
    ax.legend()
    fig.savefig(out / 'pr.png', bbox_inches='tight')
    plt.close(fig)
    labels = names + ['background']
    fig, ax = plt.subplots()
    ax.imshow(matrix, cmap='Blues')
    ax.set(
        xticks=range(len(labels)),
        yticks=range(len(labels)),
        xticklabels=labels,
        yticklabels=labels,
        xlabel='Predicted',
        ylabel='Actual',
    )
    for (i, j), value in np.ndenumerate(matrix):
        ax.text(j, i, str(value), ha='center', color='white' if value > matrix.max() / 2 else 'black')
    fig.savefig(out / 'confusion.png', bbox_inches='tight')
    plt.close(fig)
    (out / 'errors.json').write_text(json.dumps(errors, indent=2))
    hits = int(matrix.trace())
    return dict(
        images=len(entries),
        mAP50_95=float(ev.stats[0]),
        mAP50=float(ev.stats[1]),
        precision=hits / max(1, int(matrix[:, :-1].sum())),
        recall=hits / len(annotations),
        per_class=per_class,
        confusion=matrix.tolist(),
        labels=labels,
        size=model.size,
        examples=[e['file_name'] for e in entries],
    )


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('folder', type=Path)
    p.add_argument('--models', type=Path, nargs='+', required=True)
    p.add_argument('--split', choices=['val', 'test'], default='val')
    p.add_argument('--out', type=Path, required=True)
    p.add_argument('--threads', type=int, default=4)
    a = p.parse_args()
    report = dict(
        **provenance(),
        dataset_sha256=audit(a.folder)['fingerprint'],
        split=a.split,
        threads=a.threads,
        score_floor=0.001,
        operating_threshold=0.35,
        iou=0.5,
        nms=0.45,
        models=[],
    )
    for i, path in enumerate(a.models):
        if path.suffix == '.pt':
            from torch_backend import TorchDetector

            model = TorchDetector(path, a.threads, 640)
        else:
            model = Detector(path, a.threads)
        if i and model.size != report['models'][0]['size']:
            raise ValueError('Resolution must match')
        data = evaluate(a.folder, a.split, model, a.out / str(i))
        report['models'].append(dict(file=path.name, sha256=fingerprint(path), **data))
    (a.out / 'comparison.json').write_text(json.dumps(report, indent=2))
