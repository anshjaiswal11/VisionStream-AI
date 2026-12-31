import json
import sys
from pathlib import Path

import cv2
from fastapi.testclient import TestClient

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root/'services/cv-inference'))
from app import app, engine

client = TestClient(app)
image = root/'tests/traffic.jpg'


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
        assert .35 <= b['score'] <= 1


def test_invalid():
    assert client.post('/detect', files={'file': ('bad.jpg', b'bad')}).status_code == 422
    assert client.post('/detect?confidence=4', files={'file': ('bad.jpg', b'bad')}).status_code == 422


def test_health():
    assert 'car' in client.get('/health').json()['labels']
