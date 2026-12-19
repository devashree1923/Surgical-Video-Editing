from typing import List

from cv2 import Mat
from modules.module import Parameter, StreamInfo
from .module import Module
from ultralytics import YOLO
from pathlib import Path


class Instrument(Module):
    def __init__(self) -> None:
        self.path = str(Path(__file__).resolve().parents[1] / 'backend' / 'model' / 'best.pt')
        self.model = YOLO(self.path)
        self.detections = []
    def register(self, info: StreamInfo) -> List[Parameter]:
        return []
    def run(self, frame: Mat) -> None:
        results = self.model(frame, save=False, save_txt=False, imgsz=640, conf = 0.55)
        if len(results[0]) > 0:
            self.detections.append(1)
        else:
            self.detections.append(0)

    def results(self) -> List[float]:
        return self.detections
    


