import json
from pathlib import Path
import sys
import cv2
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'services/cv-inference/training'))
from annotate import prepare, reviewed, compare
from dataset import assemble, assign, audit


def fixture(root):
    for d in ['labels', 'images']:
        (root / d).mkdir()
    (root / 'classes.txt').write_text('motorcycle\ntruck\ncar\nbus')
    rows = ['id,session,status']
    for i in range(10):
        rows.append(f'{i},session{i // 2},dataset')
        cv2.imwrite(str(root / f'images/{i}.png'), np.full((60, 130, 3), i, np.uint8))
        (root / f'labels/{i}.txt').write_text('2 .5 .5 .2 .3')
    (root / 'sources.csv').write_text('\n'.join(rows))


def test_split_remap_and_audit(tmp_path):
    fixture(tmp_path)
    d = tmp_path / 'ready'
    result = assemble(tmp_path, d)
    assert sum(s['boxes']['car'] for s in result['counts'].values()) == 10
    assert 'path:' not in (d / 'data.yaml').read_text()
    assert next((d / 'labels/train').glob('*.txt')).read_text().startswith('0 ')
    records = json.loads((d / 'manifest.json').read_text())['items']
    assert len({v['session'] for v in records.values()}) == 5
    assert assign(list(records.values())) == assign(list(reversed(records.values())))
    (d / 'labels/test/orphan.txt').write_text('')
    with pytest.raises(ValueError, match='Orphan'):
        audit(d)
    (d / 'labels/test/orphan.txt').unlink()
    next((d / 'labels/test').glob('*.txt')).write_text('1 nan .5 .1 .1')
    with pytest.raises(ValueError, match='non-finite'):
        audit(d)
    with pytest.raises(ValueError, match='three'):
        assign([dict(session='only')])
    with pytest.raises(ValueError, match='conflicting'):
        assign(
            [
                dict(session=str(i // 2), split=s)
                for i, s in enumerate(['train', 'test', 'val', 'val', 'train'])
            ]
        )


def test_no_unreviewed_ground_truth(tmp_path):
    fixture(tmp_path)
    src = tmp_path / 'sources.csv'
    src.write_text(src.read_text().replace('dataset', 'pending'))
    with pytest.raises(ValueError, match='Unreviewed'):
        assemble(tmp_path, tmp_path / 'ready')


def test_manifest_leaks_and_manual_yaml(tmp_path):
    fixture(tmp_path)
    d = tmp_path / 'ready'
    assemble(tmp_path, d)
    (d / 'data.yaml').write_text('custom: preserve')
    audit(d)
    assert (d / 'data.yaml').read_text() == 'custom: preserve'
    assert (d / 'audited.yaml').exists()
    manifest = d / 'manifest.json'
    data = json.loads(manifest.read_text())
    items = data['items']

    def first(split):
        return next(v for k, v in items.items() if k.startswith(split + '/'))

    first('test')['session'] = first('train')['session']
    manifest.write_text(json.dumps(data))
    with pytest.raises(ValueError, match='Session leakage'):
        audit(d)


def test_prepare_repeat_and_confirmed_negative(tmp_path):
    raw, out, correction = [tmp_path / s for s in ['raw', 'queue', 'manual']]
    raw.mkdir()
    (raw / 'a__01.jpg').write_bytes(Path(__file__).with_name('traffic.jpg').read_bytes())
    prepare(raw, out, traffic=True)
    key = next(iter(json.loads((out / 'review.json').read_text())))
    label = out / 'labels' / (key + '.txt')
    label.write_text('preserve')
    prepare(raw, out, traffic=True)
    assert label.read_text() == 'preserve'
    (correction / 'labels').mkdir(parents=True)
    (correction / 'classes.txt').write_bytes((out / 'classes.txt').read_bytes())
    (correction / 'labels' / label.name).write_text('')
    (correction / 'decisions.csv').write_text('id,decision\n' + key + ',negative')
    reviewed(out, correction, tmp_path / 'result')
    compare(out, tmp_path / 'result', key, tmp_path / 'visual.png')
    assert (tmp_path / 'visual.png').is_file()
