from pathlib import Path
import sys
import pytest
sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'services/cv-inference/training'))
from annotate import validate_line, audit


def test_labels():
    validate_line('0 0.5 0.5 1 1', 1)
    for row in ['0 0.5 0.5', '0 0.5 0.5 0 1', '0 nan 0.5 1 1', '1 0.5 0.5 1 1', '0 .1 .5 1 1']:
        with pytest.raises(ValueError):
            validate_line(row, 1)


def test_data_leakage(tmp_path):
    (tmp_path/'classes.txt').write_text('car')
    for split in ['train','val']:
        images, labels = tmp_path/'images'/split, tmp_path/'labels'/split
        images.mkdir(parents=True)
        labels.mkdir(parents=True)
        (images/'sample.jpg').write_bytes(Path(__file__).with_name('traffic.jpg').read_bytes())
        (labels/'sample.txt').write_text('0 0.5 0.5 0.1 0.2')
    with pytest.raises(ValueError, match='Duplicate image'):
        audit(tmp_path)
