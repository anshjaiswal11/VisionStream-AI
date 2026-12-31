from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'services/cv-inference'))
from tracker import VehicleTracker


def car(y, x=0.5, label='car'):
    return dict(label=label, box=[x - 0.05, y - 0.05, x + 0.05, y + 0.05])


def trip(source):
    tracker = VehicleTracker(source)
    rows = []
    for i, y in enumerate([0.45, 0.49, 0.51, 0.48, 0.55, 0.52, 0.45, 0.55]):
        rows.append(tracker.update([car(y)], i * 0.25))
    assert all(not r['crossings'] for r in rows[:4])
    assert (rows[-1]['entries'], rows[-1]['exits'], rows[-1]['confirmed']) == (1, 1, 1)
    return [c['id'] for row in rows for c in row['crossings']]


def test_jitter_retries_and_concurrent_sources():
    with ThreadPoolExecutor(3) as pool:
        a, b, again = pool.map(trip, ['a', 'b', 'a'])
    assert a == again == ['a:1:entry', 'a:1:exit']
    assert set(a).isdisjoint(b)


def test_stationary_occlusion_timeout_and_reset():
    t = VehicleTracker('source')
    for i in range(20):
        boxes = [car(0.4)]
        result = t.update(boxes, i * 0.25)
        assert not result['crossings']
    assert result['confirmed'] == 1 and len(boxes[0]['path']) == 8
    t.update([], 5)
    assert t.update([car(0.55)], 5.42)['entries'] == 1
    t.update([], 7)
    assert not t.active
    assert not t.update([car(0.44)], 7.1)['exits']
    assert t.update([car(0.44)], 7.5)['confirmed'] == 2
    with pytest.raises(ValueError):
        t.update([], 7.5)
    t.reset()
    assert t.update([], 0)['confirmed'] == 0


def test_class_and_one_to_one_matching():
    t = VehicleTracker('two')
    t.update([car(0.4, 0.2), car(0.4, 0.7), car(0.4, 0.7, 'bus')], 0)
    boxes = [
        car(0.39, 0.68),
        car(0.39, 0.21),
        car(0.39, 0.69, 'bus'),
        car(0.39, 0.25),
        car(0.39, 0.2, 'person'),
    ]
    assert t.update(boxes, 0.25)['confirmed'] == 3
    assert [b.get('trackId') for b in boxes] == [2, 1, 3, None, None]
