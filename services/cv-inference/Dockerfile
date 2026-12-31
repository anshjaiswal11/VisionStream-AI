FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt && useradd -m vision
COPY app.py detector.py tracker.py ./
COPY models/yolo11n.onnx models/yolo11n.onnx
USER vision
EXPOSE 8000
CMD ["python","-m","uvicorn","app:app","--host","0.0.0.0","--port","8000"]
