"""CPU batch-one latency. Decode once and reuse identical frames in every repeat."""

import argparse
import json
import os
import sys
from pathlib import Path
from time import perf_counter
import cv2
import numpy as np
from detector import Detector, frames, REPLAY_CUTOFF
from training.experiment import provenance, fingerprint

DEFAULT = Path(__file__).parent / 'models/yolo11n.onnx'


def decode(path, count):
    video = cv2.VideoCapture(str(path))
    batch = []
    try:
        for _ in range(count):
            ok, frame = video.read()
            if not ok:
                break
            batch.append(frame)
    finally:
        video.release()
    if not batch:
        raise ValueError('No decodable frames. Provide a valid, nonempty video.')
    return batch


def measure(model, batch, samples, warmup, threshold):
    for i in range(warmup):
        model.detect(batch[i % len(batch)], threshold)
    timings = []
    start = perf_counter()
    for i in range(samples):
        t0 = perf_counter()
        x, offset, dims = model.preprocess(batch[i % len(batch)])
        t1 = perf_counter()
        raw = model.forward(x)
        t2 = perf_counter()
        model.postprocess(raw, offset, dims, threshold)
        t3 = perf_counter()
        timings.append([(t1 - t0) * 1000, (t2 - t1) * 1000, (t3 - t2) * 1000, (t3 - t0) * 1000])
    elapsed = perf_counter() - start
    med, p95 = np.percentile(timings, [50, 95], axis=0)
    result = dict(
        pre_ms=med[0],
        graph_ms=med[1],
        post_ms=med[2],
        median_ms=med[3],
        p95_ms=p95[3],
        fps=samples / elapsed,
        elapsed=elapsed,
    )
    try:
        import psutil

        result['process_peak_bytes'] = getattr(psutil.Process().memory_info(), 'peak_wset', None)
        if os.name != 'nt':
            import resource, sys

            result['process_peak_bytes'] = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * (
                1 if sys.platform == 'darwin' else 1024
            )
    except ImportError:
        pass
    return result


def markdown(report):
    rows = [
        '| Engine | Threads | MiB | Pre ms | Graph ms | Post ms | Median ms | p95 ms | FPS |',
        '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ]
    for c in report['runs']:
        values = [
            np.median([row[key] for row in c['repeats']])
            for key in ('pre_ms', 'graph_ms', 'post_ms', 'median_ms', 'p95_ms', 'fps')
        ]
        rows.append(
            f'| {c["engine"]} | {c["threads"]} | {c["bytes"] / 2**20:.2f} | '
            + ' | '.join(f'{n:.2f}' for n in values)
            + ' |'
        )
    return '\n'.join(rows) + '\n'


def run(a):
    if min(a.samples, a.repeats, a.frames, *a.threads) < 1 or a.warmup < 0 or not 0.1 <= a.confidence <= 1:
        raise ValueError(
            'Positive samples, repeats, frames and threads, nonnegative warmup and confidence 0.1–1 required'
        )
    baseline = Detector(a.model, a.threads[0])
    if a.demo:
        data = list(frames(a.video, baseline, 8, REPLAY_CUTOFF))
        Path(a.demo).parent.mkdir(parents=True, exist_ok=True)
        Path(a.demo).write_text(json.dumps(data, separators=(',', ':')))
        return
    batch = decode(a.video, a.frames)
    cv2.setNumThreads(1)
    report = dict(
        **provenance(),
        video=a.video.name,
        video_sha256=fingerprint(a.video),
        device='cpu',
        size=baseline.size,
        batch=1,
        frames=len(batch),
        samples=a.samples,
        warmup=a.warmup,
        confidence=a.confidence,
        nms=0.45,
        opencv_threads=1,
        runs=[],
        skipped=[],
    )
    for backend, path in [('ORT FP32', a.model), ('PyTorch FP32', a.torch), ('ORT INT8', a.int8)]:
        if not path:
            continue
        if not path.is_file():
            report['skipped'].append(backend + ' missing ' + path.name)
            continue
        for threads in a.threads:
            try:
                if backend.startswith('PyTorch'):
                    from torch_backend import TorchDetector

                    model = TorchDetector(path, threads, baseline.size)
                else:
                    model = Detector(path, threads)
                if baseline.size != model.size or baseline.names != model.names:
                    raise ValueError('Resolution or classes differ')
                if backend.startswith('PyTorch'):
                    blob, offset, dims = baseline.preprocess(batch[0])
                    a0, b0 = baseline.forward(blob), model.forward(blob)
                    # Scores for every anchor, box coordinates for the detections that reach clients.
                    np.testing.assert_allclose(a0[:, 4:], b0[:, 4:], rtol=1e-4, atol=1e-4)
                    left, right = [baseline.postprocess(y, offset, dims, a.confidence) for y in (a0, b0)]
                    np.testing.assert_array_equal([b['label'] for b in left], [b['label'] for b in right])
                    np.testing.assert_allclose(
                        [b['box'] for b in left], [b['box'] for b in right], atol=0.0002
                    )
                repeats = [measure(model, batch, a.samples, a.warmup, a.confidence) for _ in range(a.repeats)]
            except (ImportError, ValueError, RuntimeError) as error:
                if backend == 'ORT FP32':
                    raise
                report['skipped'].append(backend + ' ' + str(error))
                break
            report['runs'].append(
                dict(
                    engine=backend,
                    sha256=fingerprint(path),
                    bytes=path.stat().st_size,
                    threads=threads,
                    repeats=repeats,
                )
            )
            print(backend, threads, round(repeats[-1]['median_ms'], 2), 'ms', file=sys.stderr, flush=True)
    # Preserve the original single-model CLI summary for scripts that read stdout.
    if len(report['runs']) == 1:
        for key in ('median_ms', 'p95_ms', 'fps'):
            report[key] = float(np.median([r[key] for r in report['runs'][0]['repeats']]))
    if a.out:
        a.out.parent.mkdir(parents=True, exist_ok=True)
        a.out.write_text(json.dumps(report, indent=2))
        a.out.with_suffix('.md').write_text(markdown(json.loads(a.out.read_text())))
    else:
        print(json.dumps(report, indent=2))
    for reason in report['skipped']:
        print('SKIPPED:', reason, file=sys.stderr)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('video', type=Path)
    p.add_argument('--model', type=Path, default=Path(os.getenv('MODEL_PATH', DEFAULT)))
    p.add_argument('--samples', type=int, default=100)
    p.add_argument('--demo')
    p.add_argument('--torch', type=Path)
    p.add_argument('--int8', type=Path)
    p.add_argument('--threads', nargs='+', type=int, default=[int(os.getenv('ORT_THREADS', 4))])
    p.add_argument('--repeats', type=int, default=1)
    p.add_argument('--frames', type=int, default=16)
    p.add_argument('--warmup', type=int, default=5)
    p.add_argument('--confidence', type=float, default=0.35)
    p.add_argument('--out', type=Path)
    args = p.parse_args()
    try:
        run(args)
    except (ValueError, OSError, RuntimeError, AssertionError) as exc:
        p.error(str(exc))
