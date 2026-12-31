"""One tracker per video stream. No process-wide source registry."""

from collections import deque
from dataclasses import dataclass, field
from math import dist

VEHICLES = {'car', 'bus', 'truck', 'motorcycle'}


@dataclass
class Track:
    number: int
    label: str
    seen: float
    path: deque = field(default_factory=lambda: deque(maxlen=8))
    side: int = 0
    counted: set = field(default_factory=set)


class VehicleTracker:
    def __init__(self, source, gate=0.14, timeout=1.0, line=0.5, margin=0.025):
        self.source = source
        self.gate, self.timeout = gate, timeout
        self.line, self.margin = line, margin
        self.reset()

    def reset(self):
        self.active: dict[int, Track] = {}
        self.next_id = 1
        self.confirmed = self.entries = self.exits = 0
        self.time = -1

    def update(self, boxes, time):
        if time <= self.time:
            raise ValueError('Expected increasing video timestamps')
        self.time = time
        self.active = {i: t for i, t in self.active.items() if time - t.seen <= self.timeout}
        centers, candidates = {}, []
        for j, box in enumerate(boxes):
            if box['label'] not in VEHICLES:
                continue
            x, y, r, b = box['box']
            point = centers[j] = ((x + r) / 2, (y + b) / 2)
            for i, track in self.active.items():
                if track.label != box['label']:
                    continue
                distance = dist(point, track.path[-1])
                # Allow a larger displacement after a short gap, capped at two gates.
                if distance <= self.gate * min(2, max(1, (time - track.seen) / 0.25)):
                    candidates.append((distance, i, j))
        matched, used = {}, set()
        for _, i, j in sorted(candidates):
            if i not in used and j not in matched:
                matched[j] = self.active[i]
                used.add(i)
        crossings = []
        for j, point in centers.items():
            track = matched.get(j)
            if track is None:
                track = Track(self.next_id, boxes[j]['label'], time)
                self.active[self.next_id] = track
                self.next_id += 1
            track.seen = time
            track.path.append(point)
            confirmed = len(track.path) >= 2
            if len(track.path) == 2:
                self.confirmed += 1
            if confirmed:
                boxes[j].update(trackId=track.number, path=list(track.path))
            delta = point[1] - self.line
            if abs(delta) <= self.margin:
                continue
            side = 1 if delta > 0 else -1
            if confirmed and track.side == -side and side not in track.counted:
                track.counted.add(side)
                self.entries += int(side > 0)
                self.exits += int(side < 0)
                direction = 'entry' if side > 0 else 'exit'
                crossings.append(
                    dict(
                        id=f'{self.source}:{track.number}:{direction}',
                        trackId=track.number,
                        direction=direction,
                    )
                )
            track.side = side
        return dict(
            confirmed=self.confirmed,
            entries=self.entries,
            exits=self.exits,
            crossings=crossings,
            line=self.line,
        )
