from pathlib import Path
import sys
import cv2
import numpy as np
import pytest

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / 'services/cv-inference'))
from benchmark import DEFAULT, decode, measure, run
from detector import Detector


def test_missing_or_empty_media_and_bad_graph(tmp_path):
    video = tmp_path / 'empty.mp4'
    video.touch()
    with pytest.raises(ValueError, match='decodable'):
        decode(video, 1)
    with pytest.raises(ValueError, match='graph'):
        Detector(video)


def test_optional_backend_and_counts(tmp_path):
    from argparse import Namespace
    import json

    args = Namespace(
        video=root / 'frontend/public/highway.mp4',
        model=DEFAULT,
        torch=tmp_path / 'missing.pt',
        int8=None,
        threads=[1],
        frames=1,
        samples=1,
        repeats=1,
        warmup=0,
        confidence=0.35,
        demo=None,
        out=tmp_path / 'report.json',
    )
    run(args)
    report = json.loads(args.out.read_text())
    assert report['skipped'] == ['PyTorch FP32 missing missing.pt']
    assert report['median_ms'] > 0 and report['fps'] > 0
    assert len(report['runs']) == 1 and args.out.with_suffix('.md').exists()
    args.samples = 0
    with pytest.raises(ValueError, match='Positive'):
        run(args)


def test_cpu_parity_and_empty_predictions():
    batch = [cv2.imread(str(root / 'tests/traffic.jpg')), np.zeros((150, 300, 3), np.uint8)]
    models = [Detector(threads=t) for t in (1, 2, 4)]
    for image in batch:
        baseline = models[0].detect(image)['boxes']
        for candidate in models[1:]:
            boxes = candidate.detect(image)['boxes']
            assert [b['label'] for b in baseline] == [b['label'] for b in boxes]
            for x, y in zip(baseline, boxes):
                np.testing.assert_allclose(x['box'] + [x['score']], y['box'] + [y['score']], atol=0.0002)
    assert not baseline
    result = measure(models[0], batch, 2, 1, 0.35)
    assert 0 < result['graph_ms'] <= result['median_ms'] <= result['p95_ms']
