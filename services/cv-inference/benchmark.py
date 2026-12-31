import argparse
import json
import platform
import time
import cv2
import numpy as np
from detector import Detector, frames

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('video')
    parser.add_argument('--model')
    parser.add_argument('--samples', type=int, default=100)
    parser.add_argument('--demo', help='Write detections for the bundled sample')
    args = parser.parse_args()
    engine = Detector(args.model)
    if args.demo:
        with open(args.demo, 'w') as out:
            json.dump(list(frames(args.video, engine, 8, 0.4)), out, separators=(',', ':'))
    else:
        capture = cv2.VideoCapture(args.video)
        batch = []
        for _ in range(16):
            ok, frame = capture.read()
            if ok:
                batch.append(frame)
        capture.release()
        for frame in batch[:5]:
            engine.detect(frame)
        start = time.perf_counter()
        latencies = [engine.detect(batch[i % len(batch)])['latency'] for i in range(args.samples)]
        elapsed = time.perf_counter()-start
        print(json.dumps(dict(cpu=platform.processor(), samples=args.samples,
                              median_ms=np.median(latencies), p95_ms=np.percentile(latencies, 95),
                              fps=args.samples/elapsed), indent=2))
