import json
import os
import tempfile
from uuid import uuid4
from tracker import VehicleTracker
from threading import BoundedSemaphore

os.environ.setdefault('OPENCV_IO_MAX_IMAGE_PIXELS', '25000000')
os.environ.setdefault('OPENCV_FFMPEG_CAPTURE_OPTIONS', 'protocol_whitelist;file')
import cv2
import numpy as np
from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.responses import StreamingResponse
from detector import Detector, frames, DEFAULT_CUTOFF, REPLAY_CUTOFF

app = FastAPI(title='VisionStream inference')
engine = Detector()
slots = BoundedSemaphore(int(os.getenv('CONCURRENCY', 2)))


@app.get('/health')
def health():
    return {'ready': True, 'labels': list(engine.names.values()), 'size': engine.size,
            'cutoff': DEFAULT_CUTOFF, 'replayCutoff': REPLAY_CUTOFF}


@app.post('/detect')
def detect(file: UploadFile = File(), confidence: float = Query(DEFAULT_CUTOFF, ge=0.1, le=1),
           tracking: bool = False, session: str | None = Query(None, pattern=r'^[a-zA-Z0-9_-]{1,64}$')):
    if not file.size or file.size > 100 * 1024**2:
        raise HTTPException(413, 'Expected a nonempty file up to 100 MB')
    header = file.file.read(16)
    file.file.seek(0)
    if header.startswith((b'\xff\xd8\xff', b'\x89PNG')) or header[8:12] == b'WEBP':
        try:
            decoded = cv2.imdecode(np.frombuffer(file.file.read(), np.uint8), cv2.IMREAD_COLOR)
        except cv2.error:
            decoded = None
        if decoded is None:
            raise HTTPException(422, 'Invalid image')
        with slots:
            result = dict(time=0, cutoff=confidence, **engine.detect(decoded, confidence))
        return StreamingResponse(iter([json.dumps(result)+'\n']), media_type='application/x-ndjson')
    if header[4:8] != b'ftyp' and not header.startswith(b'\x1aE\xdf\xa3'):
        raise HTTPException(422, 'Expected JPEG, PNG, WebP, MP4 or WebM')

    def stream():
        with slots, tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, 'video')
            with open(path, 'wb') as target:
                while chunk := file.file.read(1024**2):
                    target.write(chunk)
            try:
                tracker = VehicleTracker(session or str(uuid4())) if tracking else None
                for frame in frames(path, engine, confidence=confidence):
                    frame['cutoff'] = confidence
                    if tracker:
                        frame['tracking'] = tracker.update(frame['boxes'], frame['time'])
                    yield json.dumps(frame) + '\n'
            except (ValueError, cv2.error) as error:
                yield json.dumps({'error': str(error) if isinstance(error, ValueError) else 'Video decode failed'})+'\n'

    return StreamingResponse(stream(), media_type='application/x-ndjson')
