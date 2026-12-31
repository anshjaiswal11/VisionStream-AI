from pathlib import Path
from ultralytics import YOLO

if __name__ == '__main__':
    weights = Path(__file__).parent / "models" / "yolo11n.pt"
    weights.parent.mkdir(exist_ok=True)
    YOLO(str(weights)).export(format='onnx', imgsz=640, opset=17, simplify=False, dynamic=False)
