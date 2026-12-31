"""Prepare reviewable YOLO labels and validate a human-reviewed dataset."""
import argparse
import hashlib
import math
from pathlib import Path
import sys

import cv2
import yaml

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from detector import Detector


def validate_line(line, classes):
    parts = line.split()
    if len(parts) != 5 or not parts[0].isdigit() or int(parts[0]) >= classes:
        raise ValueError('Expected class cx cy w h')
    x, y, w, h = map(float, parts[1:])
    if not all(map(math.isfinite, (x, y, w, h))) or min(w, h) <= 0:
        raise ValueError('Invalid size or non-finite coordinate')
    if min(x-w/2, y-h/2) < -1e-5 or max(x+w/2, y+h/2) > 1.00001:
        raise ValueError('Box outside image bounds')


def prepare(folder, out, model):
    detector = Detector(model)
    names = detector.names
    ids = {name: idx for idx, name in names.items()}
    seen = set()
    for path in sorted(folder.rglob('*')):
        if path.suffix.lower() not in {'.png', '.jpg', '.jpeg', '.webp'}:
            continue
        image = cv2.imread(str(path))
        if image is None:
            print('Unreadable:', path)
            continue
        digest = hashlib.sha256(image.tobytes()).hexdigest()
        if digest in seen:
            print('Duplicate:', path)
            continue
        seen.add(digest)
        dest = out/'images'/(digest[:20]+'.png')
        label = out/'labels'/(dest.stem+'.txt')
        if label.exists():
            continue  # Never overwrite corrections on rerun.
        dest.parent.mkdir(parents=True, exist_ok=True)
        label.parent.mkdir(parents=True, exist_ok=True)
        rows = []
        for box in detector.detect(image)['boxes']:
            x, y, r, b = box['box']
            rows.append(f"{ids[box['label']]} {(x+r)/2:.6f} {(y+b)/2:.6f} {r-x:.6f} {b-y:.6f}")
        if not cv2.imwrite(str(dest), image):
            raise OSError(dest)
        label.write_text('\n'.join(rows))
    out.mkdir(parents=True, exist_ok=True)
    (out/'classes.txt').write_text('\n'.join(names.values()))
    print(len(seen), 'unique images. Review each proposal before splitting.')


def audit(folder):
    names = (folder/'classes.txt').read_text().splitlines()
    if not names or len(set(names)) != len(names):
        raise ValueError('Expected unique class names')
    seen = {}
    for split in ['train', 'val']:
        images = sorted(p for p in (folder/'images'/split).glob('*') if p.suffix.lower() in {'.png','.jpg','.jpeg','.webp'})
        if not images:
            raise ValueError(f'Empty split: {split}')
        for path in images:
            image = cv2.imread(str(path))
            if image is None:
                raise ValueError(f'Cannot decode {path}')
            digest = hashlib.sha256(image.tobytes()).digest()
            if digest in seen:
                raise ValueError(f'Duplicate image: {path} and {seen[digest]}')
            seen[digest] = path
            file = folder/'labels'/split/(path.stem+'.txt')
            rows = file.read_text().splitlines()
            if len(rows) != len(set(rows)):
                raise ValueError(f'Duplicate label in {file}')
            for number, row in enumerate(rows, 1):
                try:
                    validate_line(row, len(names))
                except ValueError as error:
                    raise ValueError(f'{file}:{number}: {error}') from error
    config = dict(path=folder.resolve().as_posix(), train='images/train', val='images/val', names=names)
    (folder/'data.yaml').write_text(yaml.safe_dump(config, sort_keys=False))
    print('Validated', len(seen), 'images')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['prepare', 'audit'])
    parser.add_argument('folder', type=Path)
    parser.add_argument('--out', type=Path, default=Path('datasets/review'))
    parser.add_argument('--model')
    args = parser.parse_args()
    if args.action == 'prepare':
        prepare(args.folder, args.out, args.model)
    else:
        audit(args.folder)
