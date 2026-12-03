"""Optional local MobileNetV2 plant-leaf classifier for Farm Voice.

The PlantDoc-fine-tuned MobileNetV2 v1.1 model is installed by
Install_Crop_AI_Model.bat and runs on this PC. Uploaded leaf images are never
sent to Google or Hugging Face. Inference uses the model card's single-leaf
processor and its published PlantDoc temperature calibration. A low-confidence
or crop-mismatched result is returned as uncertain rather than asserted.
"""
from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any

MODEL_ID = "neghani/plantvillage-mobilenetv2"
MODEL_REVISION = "v1.1"  # Stage 2: fine-tuned with Cropped-PlantDoc images.
MODEL_LICENSE = "Apache-2.0"
MODEL_CARD_URL = f"https://huggingface.co/{MODEL_ID}"
# The model publisher's Stage-2 PlantDoc validation selected 0.50 as the
# highest-coverage threshold meeting its >=70% accepted-answer precision rule.
# It is not a guarantee of accuracy on a user's farm or phone camera.
FIELD_SCREEN_THRESHOLD = 0.50
CALIBRATION_TEMPERATURE_FALLBACK = 1.0


def _app_data_root() -> Path:
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))
    return base / "FarmVoice"


MODEL_HOME = _app_data_root() / "model-cache"
HF_CACHE = MODEL_HOME / "hub"


class MobileNetV2PlantModel:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._model: Any = None
        self._processor: Any = None
        self._torch: Any = None
        self._snapshot_path: Path | None = None
        self._temperature = CALIBRATION_TEMPERATURE_FALLBACK
        self._calibration_loaded = False
        self._load_error: str | None = None

    @staticmethod
    def _dependency_status() -> dict[str, bool]:
        try:
            from importlib.util import find_spec
            return {
                "torch": find_spec("torch") is not None,
                "transformers": find_spec("transformers") is not None,
                "safetensors": find_spec("safetensors") is not None,
                "huggingface_hub": find_spec("huggingface_hub") is not None,
            }
        except Exception:
            return {"torch": False, "transformers": False, "safetensors": False, "huggingface_hub": False}

    def status(self) -> dict[str, Any]:
        dependencies = self._dependency_status()
        if not all(dependencies.values()):
            missing = [name for name, present in dependencies.items() if not present]
            state = "dependencies_missing"
            message = "Optional model packages missing: " + ", ".join(missing)
        else:
            try:
                from huggingface_hub import snapshot_download
                snapshot = Path(snapshot_download(
                    repo_id=MODEL_ID,
                    revision=MODEL_REVISION,
                    cache_dir=str(HF_CACHE),
                    local_files_only=True,
                    allow_patterns=["config.json", "preprocessor_config.json", "model.safetensors", "calibration.json", "threshold.json"],
                ))
                required = ("config.json", "preprocessor_config.json", "model.safetensors", "calibration.json")
                self._snapshot_path = snapshot
                self._load_calibration(snapshot)
                if not all((snapshot / name).is_file() for name in required) or not self._calibration_loaded:
                    raise FileNotFoundError("The pinned MobileNetV2 v1.1 snapshot is incomplete (valid calibration.json is required).")
                state = "ready" if self._model is not None else "downloaded"
                message = ("PlantDoc-fine-tuned MobileNetV2 v1.1 is loaded locally" if state == "ready"
                           else "PlantDoc-fine-tuned MobileNetV2 v1.1 is downloaded; it will load on the next assessment")
            except Exception:
                state = "not_downloaded"
                message = "MobileNetV2 is not installed yet. Run Install_Crop_AI_Model.bat once."
        return {
            "id": MODEL_ID,
            "revision": MODEL_REVISION,
            "license": MODEL_LICENSE,
            "url": MODEL_CARD_URL,
            "state": state,
            "ready": state in {"ready", "downloaded"},
            "dependencies": dependencies,
            "message": message,
            "confidence_threshold": FIELD_SCREEN_THRESHOLD,
            "temperature_calibrated": self._calibration_loaded,
            "temperature": self._temperature if self._calibration_loaded else None,
            "class_count": 38,
            "crop_count": 14,
            "runs_locally": True,
            "images_uploaded_to_provider": False,
        }

    def download(self) -> Path:
        """Download only model config, processor config and safetensors weights."""
        from huggingface_hub import snapshot_download
        MODEL_HOME.mkdir(parents=True, exist_ok=True)
        snapshot = Path(snapshot_download(
            repo_id=MODEL_ID,
            revision=MODEL_REVISION,
            cache_dir=str(HF_CACHE),
            local_files_only=False,
            allow_patterns=["config.json", "preprocessor_config.json", "model.safetensors", "calibration.json", "threshold.json"],
        ))
        self._snapshot_path = snapshot
        self._load_calibration(snapshot)
        required = ("config.json", "preprocessor_config.json", "model.safetensors", "calibration.json")
        if not all((snapshot / name).is_file() for name in required) or not self._calibration_loaded:
            raise FileNotFoundError("The pinned MobileNetV2 v1.1 download is incomplete (valid calibration.json is required).")
        return snapshot

    def _load_calibration(self, snapshot: Path) -> None:
        """Read only the scalar temperature from the publisher's calibration artifact."""
        calibration = snapshot / "calibration.json"
        self._temperature = CALIBRATION_TEMPERATURE_FALLBACK
        self._calibration_loaded = False
        if calibration.is_file():
            try:
                data = json.loads(calibration.read_text(encoding="utf-8"))
                value = float(data.get("temperature"))
                if 0.25 <= value <= 4.0:
                    self._temperature = value
                    self._calibration_loaded = True
            except (OSError, ValueError, TypeError, AttributeError):
                self._temperature = CALIBRATION_TEMPERATURE_FALLBACK
                self._calibration_loaded = False

    def _load_local(self) -> None:
        with self._lock:
            if self._model is not None:
                return
            from transformers import AutoImageProcessor, AutoModelForImageClassification
            from huggingface_hub import snapshot_download
            import torch
            snapshot = self._snapshot_path or Path(snapshot_download(
                repo_id=MODEL_ID, revision=MODEL_REVISION, cache_dir=str(HF_CACHE),
                local_files_only=True,
                allow_patterns=["config.json", "preprocessor_config.json", "model.safetensors", "calibration.json", "threshold.json"],
            ))
            self._snapshot_path = snapshot
            self._load_calibration(snapshot)
            required = ("config.json", "preprocessor_config.json", "model.safetensors", "calibration.json")
            if not all((snapshot / name).is_file() for name in required) or not self._calibration_loaded:
                raise FileNotFoundError("The pinned MobileNetV2 v1.1 model or calibration files are incomplete. Run Install_Crop_AI_Model.bat again.")
            processor = AutoImageProcessor.from_pretrained(
                str(snapshot), local_files_only=True, trust_remote_code=False
            )
            model = AutoModelForImageClassification.from_pretrained(
                str(snapshot), local_files_only=True, use_safetensors=True, trust_remote_code=False
            )
            model.to("cpu")
            model.eval()
            self._processor = processor
            self._model = model
            self._torch = torch
            self._load_error = None

    def predict(self, image: Any, top_k: int = 5) -> list[dict[str, Any]]:
        self._load_local()
        with self._lock:
            base = image.convert("RGB")
            # Follow the published model's intended single-leaf input and bundled
            # AutoImageProcessor preprocessing; avoid unvalidated crop/flip ensembles.
            inputs = self._processor(images=base, return_tensors="pt")
            with self._torch.inference_mode():
                logits = self._model(**inputs).logits.squeeze(0)
                probs = self._torch.softmax(logits / float(self._temperature), dim=-1)
                values, indices = self._torch.topk(probs, k=min(top_k, probs.numel()))
            id2label = self._model.config.id2label
            output: list[dict[str, Any]] = []
            for score, index in zip(values.tolist(), indices.tolist()):
                label = id2label.get(index, id2label.get(str(index), f"class_{index}"))
                output.append({
                    "label": str(label), "score": float(score),
                    "calibrated": self._calibration_loaded,
                })
            return output


MODEL = MobileNetV2PlantModel()
