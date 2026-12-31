import json
import sys
from pathlib import Path

import cv2
import numpy as np
from fastapi.testclient import TestClient

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / 'services/cv-inference'))
from app import app, engine

client = TestClient(app)
image = root / 'tests/traffic.jpg'


def test_detection():
    frame = cv2.imread(str(image))
    blob, offset, size = engine.preprocess(frame)
    assert blob.shape == (1, 3, engine.size, engine.size)
    assert blob.min() >= 0 and blob.max() <= 1
    assert size[0] == engine.size and offset[1] > 0
    response = client.post('/detect', files={'file': ('traffic.jpg', image.read_bytes())})
    result = json.loads(response.text)
    assert result['latency'] > 0
    assert any(b['label'] == 'car' for b in result['boxes'])
    for b in result['boxes']:
        x, y, r, d = b['box']
        assert 0 <= x < r <= 1 and 0 <= y < d <= 1
        assert 0.35 <= b['score'] <= 1


def test_invalid():
    assert client.post('/detect', files={'file': ('bad.jpg', b'bad')}).status_code == 422
    assert client.post('/detect?confidence=4', files={'file': ('bad.jpg', b'bad')}).status_code == 422


def test_health():
    assert 'car' in client.get('/health').json()['labels']


def test_ndjson_default_and_direct_overrides():
    def request(query):
        response = client.post('/detect' + query, files={'file': ('traffic.jpg', image.read_bytes())})
        assert response.headers['content-type'].startswith('application/x-ndjson')
        assert response.text.endswith('\n')
        return response.json()['boxes']

    assert request('') == request('?confidence=0.35')
    counts = [len(request('?confidence=' + str(t))) for t in [0.1, 0.35, 0.4, 1]]
    assert counts == sorted(counts, reverse=True)
    assert counts[-1] == 0


def test_inclusive_cutoffs():
    for score in [0.1, 0.35, 0.4, 1.0]:
        raw = np.zeros((1, len(engine.names) + 4), np.float32)
        raw[0, :5] = [0.5, 0.5, 0.2, 0.2, score]
        boxes = engine.postprocess(raw, np.zeros(4), np.ones(4), score)
        assert len(boxes) == 1
        assert (
            client.post(f'/detect?confidence={score}', files={'file': ('x.jpg', image.read_bytes())}).json()[
                'cutoff'
            ]
            == score
        )
    assert client.get('/health').json()['replayCutoff'] == 0.4
    for value in ['nan', '-1', '0.09', '1.01']:
        assert (
            client.post(
                '/detect?confidence=' + value, files={'file': ('x.jpg', image.read_bytes())}
            ).status_code
            == 422
        )
