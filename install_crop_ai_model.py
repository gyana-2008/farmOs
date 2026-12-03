from __future__ import annotations
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from crop_mobilenet import MODEL

print("Farm Voice · local MobileNetV2 v1.1 model setup")
print("This downloads model weights only. Uploaded leaf photographs are not uploaded.")
try:
    snapshot = MODEL.download()
    print(f"Model files cached at: {snapshot}")
    MODEL._load_local()
    status = MODEL.status()
    print("Model loaded successfully on CPU.")
    print(f"Revision: {status['revision']} · Classes: {status['class_count']} across {status['crop_count']} crop types")
    print(f"PlantDoc temperature calibration: {status['temperature'] if status['temperature_calibrated'] else 'not found; default 1.0 used'}")
except Exception as exc:
    print("Model setup failed:")
    print(str(exc))
    print("Check internet access, Python 64-bit, and available disk space, then retry this installer.")
    raise
