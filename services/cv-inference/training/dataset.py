"""YOLO data quality and deterministic group splitting. No training imports."""

from collections import Counter
import csv
import hashlib
import json
import math
import random
import shutil

import cv2
import numpy as np
import yaml

VEHICLES = ['car', 'bus', 'truck', 'motorcycle']
EXT = {'.jpg', '.jpeg', '.png', '.webp'}
SPLITS = ('train', 'val', 'test')


def validate_line(line, classes):
    parts = line.split()
    if len(parts) != 5 or not parts[0].isdigit() or int(parts[0]) >= classes:
        raise ValueError('Expected class cx cy w h')
    x, y, w, h = map(float, parts[1:])
    if not all(map(math.isfinite, (x, y, w, h))) or min(w, h) <= 0:
        raise ValueError('Invalid size or non-finite coordinate')
    if min(x - w / 2, y - h / 2) < -1e-5 or max(x + w / 2, y + h / 2) > 1.00001:
        raise ValueError('Box outside image bounds')


def names_at(folder):
    names = [s.strip().lower() for s in (folder / 'classes.txt').read_text(encoding='utf-8-sig').splitlines()]
    if not names or '' in names or len(set(names)) != len(names):
        raise ValueError('Expected unique class names')
    return names


def digest(image):
    return hashlib.sha256(str(image.shape).encode() + image.tobytes()).hexdigest()


def images(folder):
    return sorted(p for p in folder.glob('*') if p.suffix.lower() in EXT)


def portable_config(counts, names):
    return {**{split: 'images/' + split for split in counts}, 'names': names}


def audit(folder):
    names = names_at(folder)
    splits = SPLITS if any((folder / p / 'test').exists() for p in ['images', 'labels']) else SPLITS[:2]
    seen, hashes, errors, similar, counts, empty = {}, {}, [], [], {}, []
    fingerprint = hashlib.sha256(json.dumps(names).encode())
    manifest = folder / 'manifest.json'
    entries = json.loads(manifest.read_text())['items'] if manifest.exists() else None
    review = folder / 'review.json'
    queue = json.loads(review.read_text()) if review.exists() else {}
    sessions, keys = {}, set()
    for split in splits:
        files = images(folder / 'images' / split)
        labels = folder / 'labels' / split
        if not files:
            errors.append(f'Empty split: {split}')
        stems = {p.stem for p in files}
        if len(files) != len(stems):
            errors.append(f'Duplicate stems: {split}')
        for orphan in sorted({p.stem for p in labels.glob('*.txt')} - stems):
            errors.append(f'Orphan label: {split}/{orphan}')
        distribution = Counter()
        for path in files:
            key = split + '/' + path.stem
            if queue.get(path.stem, {}).get('status') == 'pending':
                errors.append('Unreviewed proposal: ' + key)
            keys.add(key)
            if entries is not None:
                entry = entries.get(key, {})
                if entry.get('status') not in ('dataset', 'reviewed'):
                    errors.append('Unreviewed or unknown: ' + key)
                group = entry.get('session')
                if not group or sessions.setdefault(group, split) != split:
                    errors.append('Session leakage: ' + key)
            image = cv2.imread(str(path))
            if image is None:
                errors.append('Cannot decode ' + key)
                continue
            sha = digest(image)
            if sha in seen:
                errors.append(f'Duplicate image: {key} and {seen[sha]}')
            seen[sha] = key
            small = cv2.resize(cv2.cvtColor(image, cv2.COLOR_BGR2GRAY), (9, 8))
            dhash = int.from_bytes(np.packbits(small[:, 1:] > small[:, :-1]).tobytes())
            match = next((v for k, v in hashes.items() if (dhash ^ k).bit_count() <= 4), None)
            if match:
                similar.append([key, match])
            hashes[dhash] = key
            label = labels / (path.stem + '.txt')
            if not label.exists():
                errors.append('Missing label: ' + key)
                continue
            rows = label.read_text().splitlines()
            fingerprint.update((key + sha + '\n'.join(rows)).encode())
            if not rows:
                empty.append(key)
            unique = set()
            for n, line in enumerate(rows, 1):
                try:
                    validate_line(line, len(names))
                    values = tuple(map(float, line.split()))
                    if values in unique:
                        raise ValueError('Duplicate label')
                    unique.add(values)
                    distribution[names[int(values[0])]] += 1
                except ValueError as exc:
                    errors.append(f'{key}:{n}: {exc}')
        counts[split] = {'images': len(files), 'boxes': dict(distribution)}
    if entries is not None and keys != set(entries):
        errors.append('Manifest and images do not match')
    report = dict(
        counts=counts,
        empty=empty,
        possible_near_duplicates=similar,
        errors=errors,
        fingerprint=fingerprint.hexdigest(),
    )
    (folder / 'audit.json').write_text(json.dumps(report, indent=2))
    if errors:
        raise ValueError('; '.join(errors[:6]) + ' (see audit.json)')
    # Ultralytics resolves paths relative to the YAML when path is omitted.
    config = portable_config(counts, names)
    target = folder / 'data.yaml'
    content = yaml.safe_dump(config, sort_keys=False)
    if target.exists() and yaml.safe_load(target.read_text()) != config:
        target = folder / 'audited.yaml'
    if target.exists():
        if yaml.safe_load(target.read_text()) != config:
            raise ValueError('Conflicting audited.yaml. Preserve it and audit in a new directory.')
    else:
        target.write_text(content)
    print(counts, 'near duplicate pairs to review:', len(similar), target.name)
    return report


def assign(records, seed=42):
    groups = sorted({r['session'] for r in records})
    if '' in groups or len(groups) < 3:
        raise ValueError('Need three or more independent sessions. Supply more sources.')
    if any(r.get('split') for r in records):
        fixed = {}
        for row in records:
            split = row.get('split')
            if split not in SPLITS or fixed.setdefault(row['session'], split) != split:
                raise ValueError('Missing or conflicting official split')
        if set(fixed.values()) != set(SPLITS):
            raise ValueError('Expected train, val and test groups')
        return fixed
    random.Random(seed).shuffle(groups)
    n = len(groups)
    test = max(1, round(n * 0.1))
    val = max(1, round(n * 0.2))
    return {
        group: 'test' if i < test else 'val' if i < test + val else 'train' for i, group in enumerate(groups)
    }


def assemble(folder, out, seed=42):
    names = names_at(folder)
    target = [label for label in VEHICLES if label in names]
    if not target:
        raise ValueError('No supported vehicle classes')
    with (folder / 'sources.csv').open(encoding='utf-8-sig') as src:
        records = list(csv.DictReader(src))
    if any(r['status'] not in ('dataset', 'reviewed') for r in records):
        raise ValueError('Unreviewed proposals cannot be ground truth')
    paths = images(folder / 'images')
    by_id = {p.stem: p for p in paths}
    ids = {r['id'] for r in records}
    if len(ids) != len(records) or len(paths) != len(by_id) or ids != set(by_id):
        raise ValueError('Each image must have one distinct source record')
    if ids != {p.stem for p in (folder / 'labels').glob('*.txt')}:
        raise ValueError('Missing labels or orphaned files')
    groups = assign(records, seed)
    items = {}
    out.mkdir(parents=True, exist_ok=False)
    for r in records:
        stem = r['id']
        split = groups[r['session']]
        path = by_id[stem]
        rows = []
        for line in (folder / 'labels' / (stem + '.txt')).read_text().splitlines():
            validate_line(line, len(names))
            index, coords = line.split(maxsplit=1)
            name = names[int(index)]
            if name in target:
                rows.append(str(target.index(name)) + ' ' + coords)
        for kind in ('images', 'labels'):
            (out / kind / split).mkdir(exist_ok=True, parents=True)
        shutil.copyfile(path, out / 'images' / split / path.name)
        (out / 'labels' / split / (stem + '.txt')).write_text('\n'.join(rows))
        items[split + '/' + stem] = dict(session=r['session'], status=r['status'])
    (out / 'classes.txt').write_text('\n'.join(target))
    (out / 'manifest.json').write_text(json.dumps(dict(seed=seed, items=items), indent=2))
    return audit(out)
