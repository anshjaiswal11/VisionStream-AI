"""Local proposal queue, reviewed import, grouped YOLO splits and audit."""

import argparse
from collections import Counter
import csv
import hashlib
import json
import re
import shutil
from pathlib import Path
import sys

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from detector import Detector
from dataset import EXT, VEHICLES, assemble, audit, digest, names_at, validate_line


def extract(video, out, session, rate):
    if not session or not re.fullmatch(r'[a-zA-Z0-9_-]+', session) or not 0 < rate <= 120:
        raise ValueError('Provide --session with letters, digits, - or _ and --rate in (0,120]')
    out.mkdir(exist_ok=True, parents=True)
    cap = cv2.VideoCapture(str(video))
    fps = cap.get(cv2.CAP_PROP_FPS)
    try:
        if not 0 < fps <= 240:
            raise ValueError('Unreadable video or invalid FPS')
        count = i = 0
        with (out / (session + '.csv')).open('x', newline='') as f:
            writer = csv.writer(f)
            writer.writerow(['id', 'session', 'video', 'frame', 'seconds'])
            while cap.grab():
                if i / fps >= count / rate:
                    ok, frame = cap.retrieve()
                    key = f'{session}__{i:08d}'
                    path = out / (key + '.png')
                    if not ok or path.exists() or not cv2.imwrite(str(path), frame):
                        raise ValueError(f'Cannot write {key}')
                    writer.writerow([key, session, video.name, i, round(i / fps, 6)])
                    count += 1
                i += 1
            if not count or i + 1 < cap.get(cv2.CAP_PROP_FRAME_COUNT):
                raise ValueError('Empty or truncated recording')
    finally:
        cap.release()


def prepare(folder, out, model=None, traffic=False, limit=150, session=''):
    detector = Detector(model)
    names = VEHICLES if traffic else list(detector.names.values())
    for kind in ('images', 'proposals', 'labels'):
        (out / kind).mkdir(parents=True, exist_ok=True)
    classes = out / 'classes.txt'
    if classes.exists() and names_at(out) != names:
        raise ValueError('Class order changed. Choose a new review directory.')
    if not classes.exists():
        classes.write_text('\n'.join(names))
    queue = out / 'review.json'
    records = json.loads(queue.read_text()) if queue.exists() else {}
    issues, seen = [], set()
    files = sorted(
        p for p in folder.rglob('*') if p.suffix.lower() in EXT and out.resolve() not in p.resolve().parents
    )
    # Spread the queue across the whole recording instead of choosing adjacent frames.
    if limit and len(files) > limit:
        files = [files[i] for i in np.linspace(0, len(files) - 1, limit, dtype=int)]
    for path in files:
        image = cv2.imread(str(path))
        if image is None:
            issues.append(['corrupt', path.name])
            continue
        key = (digest(image) if traffic else hashlib.sha256(image.tobytes()).hexdigest())[:20]
        if key in seen:
            issues.append(['duplicate', path.name])
            continue
        seen.add(key)
        if key in records:
            continue
        group = path.stem.split('__')[0] if '__' in path.stem else session
        if traffic and not group:
            raise ValueError('Pass --session for still images')
        dest = out / 'images' / (key + '.png')
        proposal = out / 'proposals' / (key + '.txt')
        rows, uncertain = [], False
        for box in detector.detect(image)['boxes']:
            if box['label'] not in names:
                continue
            x, y, r, b = box['box']
            uncertain |= box['score'] < 0.55
            rows.append(
                f'{names.index(box["label"])} {(x + r) / 2:.6f} {(y + b) / 2:.6f} {r - x:.6f} {b - y:.6f}'
            )
        if not dest.exists() and not cv2.imwrite(str(dest), image):
            raise OSError(dest)
        if not proposal.exists():
            proposal.write_text('\n'.join(rows))
        # Keep the original 80-class prepare layout for older tools.
        legacy = out / 'labels' / proposal.name
        if not traffic and not legacy.exists():
            shutil.copyfile(proposal, legacy)
        records[key] = dict(
            session=group,
            source=path.name,
            status='pending',
            uncertain=bool(uncertain or not rows),
            proposed=len(rows),
        )
        queue.write_text(json.dumps(records, indent=2))
    (out / 'issues.json').write_text(json.dumps(issues, indent=2))
    print(Counter(r['status'] for r in records.values()), len(issues), 'input issues')


def reviewed(folder, corrections, out):
    records = json.loads((folder / 'review.json').read_text())
    names = names_at(folder)
    if names_at(corrections) != names:
        raise ValueError('Class order differs from proposals')
    with (corrections / 'decisions.csv').open() as f:
        decisions = list(csv.DictReader(f))
    if not decisions or len({r['id'] for r in decisions}) != len(decisions):
        raise ValueError('Supply one explicit review decision per reviewed image')
    out.mkdir(parents=True, exist_ok=False)
    for sub in ['images', 'labels']:
        (out / sub).mkdir()
    shutil.copyfile(folder / 'classes.txt', out / 'classes.txt')
    with (out / 'sources.csv').open('x', newline='') as handle:
        writer = csv.writer(handle)
        writer.writerow(['id', 'session', 'status'])
        for row in decisions:
            key = row['id']
            record = records[key]
            label = corrections / 'labels' / (key + '.txt')
            lines = label.read_text().splitlines()
            if not record['session'] or row['decision'] != ('reviewed' if lines else 'negative'):
                raise ValueError('Explicit reviewed or negative decision and session required')
            for line in lines:
                validate_line(line, len(names))
            old = (folder / 'proposals' / label.name).read_text().splitlines()
            record.update(
                status='reviewed',
                decision=row['decision'],
                added=len(set(lines) - set(old)),
                removed=len(set(old) - set(lines)),
            )
            shutil.copyfile(label, out / 'labels' / label.name)
            shutil.copyfile(folder / 'images' / (key + '.png'), out / 'images' / (key + '.png'))
            writer.writerow([key, record['session'], 'reviewed'])
    (out / 'review.json').write_text(json.dumps(records, indent=2))


def compare(queue, reviewed_dir, key, dest):
    records = json.loads((reviewed_dir / 'review.json').read_text())
    if records[key]['status'] != 'reviewed':
        raise ValueError('Review this image first')
    original = cv2.imread(str(queue / 'images' / (key + '.png')))
    h, w = original.shape[:2]
    names = names_at(queue)
    panels = []
    for title, labels in [
        ('Original', None),
        ('Proposed', queue / 'proposals'),
        ('Reviewed', reviewed_dir / 'labels'),
    ]:
        panel = original.copy()
        if labels:
            for row in (labels / (key + '.txt')).read_text().splitlines():
                index, x, y, bw, bh = map(float, row.split())
                pt = (round((x - bw / 2) * w), round((y - bh / 2) * h))
                cv2.rectangle(
                    panel, pt, (round((x + bw / 2) * w), round((y + bh / 2) * h)), (60, 255, 140), 2
                )
                cv2.putText(panel, names[int(index)], pt, 0, 0.45, (60, 255, 140))
        panels.append(
            cv2.putText(
                cv2.copyMakeBorder(panel, 40, 0, 0, 0, 0), title, (5, 27), 0, 0.75, (255, 255, 255), 2
            )
        )
    if dest.exists() or not cv2.imwrite(str(dest), np.hstack(panels)):
        raise ValueError('Choose a new writable comparison image path')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['prepare', 'extract', 'review', 'split', 'compare', 'audit'])
    parser.add_argument('folder', type=Path)
    parser.add_argument('--out', type=Path, default=Path('datasets/review'))
    parser.add_argument('--model')
    parser.add_argument('--traffic', action='store_true')
    parser.add_argument('--session', default='')
    parser.add_argument('--rate', type=float, default=3)
    parser.add_argument('--limit', type=int)
    parser.add_argument('--seed', type=int, default=42)
    parser.add_argument('--corrections', type=Path)
    parser.add_argument('--id')
    args = parser.parse_args()
    folder, out = args.folder, args.out
    if args.action == 'prepare':
        limit = args.limit if args.limit is not None else (150 if args.traffic else 0)
        prepare(folder, out, args.model, args.traffic, limit, args.session)
    elif args.action == 'extract':
        extract(folder, out, args.session, args.rate)
    elif args.action == 'audit':
        audit(folder)
    elif args.action == 'split':
        assemble(folder, out, args.seed)
    elif args.action == 'review':
        reviewed(folder, args.corrections, out)
    else:
        compare(folder, args.corrections, args.id, out)
