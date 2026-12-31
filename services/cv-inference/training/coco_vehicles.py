"""Optional COCO val2017 vehicle pilot. Downloads only attribution-licensed photos."""

import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
import csv
import json
from pathlib import Path
import random
from urllib.request import urlopen

import cv2

CLASSES = ['car', 'bus', 'truck', 'motorcycle']


def fetch(annotations, out, limit):
    data = json.loads(annotations.read_text(encoding='utf8'))
    names = {c['id']: c['name'] for c in data['categories']}
    licenses = {c['id']: c['url'] for c in data['licenses']}
    boxes = defaultdict(list)
    for box in data['annotations']:
        if names[box['category_id']] in CLASSES:
            boxes[box['image_id']].append(box)
    candidates = [
        i
        for i in data['images']
        if i['id'] in boxes
        and licenses[i['license']].endswith('/by/2.0/')
        and not any(b['iscrowd'] for b in boxes[i['id']])
    ]
    random.Random(42).shuffle(candidates)
    for sub in ('images', 'labels'):
        (out / sub).mkdir(parents=True, exist_ok=True)

    def convert(image):
        stem = f'{image["id"]:012d}'
        dest = out / 'images' / (stem + '.jpg')
        if not dest.exists():
            url = 'https://s3.amazonaws.com/images.cocodataset.org/val2017/' + dest.name
            with urlopen(url, timeout=40) as response:
                content = response.read()
            dest.write_bytes(content)
        w, h = image['width'], image['height']
        decoded = cv2.imread(str(dest), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
        if decoded is None or decoded.shape[:2] != (h, w):
            raise ValueError(f'Check image {stem}')
        rows = []
        for b in boxes[image['id']]:
            x, y, width, height = b['bbox']
            label = CLASSES.index(names[b['category_id']])
            rows.append(
                f'{label} {(x + width / 2) / w:.8f} {(y + height / 2) / h:.8f} {width / w:.8f} {height / h:.8f}'
            )
        label = out / 'labels' / (stem + '.txt')
        if not label.exists():
            label.write_text('\n'.join(rows))
        return [stem, 'photo-' + stem, 'dataset', image['flickr_url'], licenses[image['license']]]

    with ThreadPoolExecutor(5) as pool:
        records = list(pool.map(convert, candidates[:limit]))
    with (out / 'sources.csv').open('x', newline='', encoding='utf8') as handle:
        writer = csv.writer(handle)
        writer.writerow(['id', 'session', 'status', 'original', 'license'])
        writer.writerows(records)
    (out / 'classes.txt').write_text('\n'.join(CLASSES))
    print(len(records), 'photos with dataset annotations, excluding crowd scenes')


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('annotations', type=Path)
    p.add_argument('output', type=Path)
    p.add_argument('--limit', type=int, default=3000)
    args = p.parse_args()
    if args.output.exists():
        p.error('Choose a new output folder')
    fetch(args.annotations, args.output, args.limit)
