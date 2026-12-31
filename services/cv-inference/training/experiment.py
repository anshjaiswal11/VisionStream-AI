"""Small provenance record shared by training and evaluation."""

from hashlib import sha256
from importlib.metadata import PackageNotFoundError, version
import platform
import subprocess
from pathlib import Path


def provenance():
    versions = {}
    for name in [
        'ultralytics',
        'torch',
        'onnxruntime',
        'onnx',
        'numpy',
        'opencv-python',
        'opencv-python-headless',
        'pycocotools',
    ]:
        try:
            versions[name] = version(name)
        except PackageNotFoundError:
            pass
    try:
        rev = subprocess.check_output(
            ['git', 'rev-parse', 'HEAD'], text=True, stderr=subprocess.DEVNULL
        ).strip()
        dirty = bool(subprocess.check_output(['git', 'status', '--porcelain']))
    except (OSError, subprocess.CalledProcessError):
        rev, dirty = None, None
    return dict(
        commit=rev,
        uncommitted=dirty,
        python=platform.python_version(),
        platform=platform.platform(),
        cpu=platform.processor(),
        versions=versions,
    )


def fingerprint(path):
    return sha256(Path(path).read_bytes()).hexdigest()
