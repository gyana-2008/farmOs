"""Farm Voice plant-health screening engine.

The optional PlantDoc-fine-tuned MobileNetV2 v1.1 is the primary 38-class
classifier when installed. A deterministic tomato-only comparator using 20
bundled views derived from ten synthetic illustrations remains as a fallback.
Neither path provides a laboratory diagnosis.
"""
from __future__ import annotations

import base64
import io
import json
import math
import threading
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any

try:
    from crop_mobilenet import MODEL as MOBILE_MODEL
except Exception:  # Optional model setup must never prevent the local dashboard from starting.
    MOBILE_MODEL = None  # type: ignore[assignment]

try:
    from PIL import Image, ImageEnhance, ImageFilter, ImageOps, ImageStat
    PIL_ERROR: str | None = None
except Exception as exc:  # pragma: no cover - surfaced by local API status
    Image = ImageEnhance = ImageFilter = ImageOps = ImageStat = None  # type: ignore[assignment]
    PIL_ERROR = str(exc)

ROOT = Path(__file__).resolve().parent
REFERENCE_DIR = ROOT / "frontend" / "assets" / "crop-references"
MANIFEST_PATH = REFERENCE_DIR / "manifest.json"
SOURCE_PAGE = "https://tomatoanswers.com/tools/tomato-leaf-disease-detector/"  # symptom-guide link, not image provenance
SOURCE_LINKS: dict[str, list[dict[str, str]]] = {
    "bacterial_spot": [
        {"label": "Clemson Extension · Tomato diseases and disorders", "url": "https://hgic.clemson.edu/factsheet/tomato-diseases-disorders/"},
    ],
    "early_blight": [
        {"label": "University of Maryland Extension · Early blight", "url": "https://extension.umd.edu/resource/early-blight-tomatoes"},
        {"label": "Clemson Extension · Tomato diseases and disorders", "url": "https://hgic.clemson.edu/factsheet/tomato-diseases-disorders/"},
    ],
    "late_blight": [
        {"label": "Clemson Extension · Tomato diseases and disorders", "url": "https://hgic.clemson.edu/factsheet/tomato-diseases-disorders/"},
    ],
    "leaf_mold": [
        {"label": "Clemson Extension · Tomato diseases and disorders", "url": "https://hgic.clemson.edu/factsheet/tomato-diseases-disorders/"},
    ],
    "septoria_leaf_spot": [
        {"label": "University of Maryland Extension · Septoria leaf spot", "url": "https://dev.extension.umd.edu/resource/septoria-leaf-spot-tomatoes"},
    ],
    "spider_mites": [
        {"label": "UC Integrated Pest Management · Spider mites", "url": "https://ipm.ucanr.edu/home-and-landscape/spider-mites/"},
    ],
    "target_spot": [
        {"label": "University of Florida IFAS · Target spot of tomato", "url": "https://ask.ifas.ufl.edu/publication/pp351"},
    ],
    "yellow_leaf_curl_virus": [
        {"label": "NC State Extension · Tomato yellow leaf curl virus", "url": "https://content.ces.ncsu.edu/tomato-yellow-leaf-curl-virus"},
    ],
    "mosaic_virus": [
        {"label": "Clemson Extension · Tomato virus infections", "url": "https://hgic.clemson.edu/factsheet/tomato-diseases-disorders/"},
    ],
    "healthy": [
        {"label": "TomatoAnswers · Tomato leaf reference guide", "url": SOURCE_PAGE},
    ],
}
DATASET_ATTRIBUTION = (
    "The ten bundled tomato-leaf reference illustrations were generated specifically for Farm Voice "
    "as synthetic examples. Each is paired with a horizontally mirrored comparison view. "
    "They are not PlantVillage photographs or verified field specimens and must not be treated "
    "as scientific evidence or a validated diagnostic dataset."
)

REFERENCE_CLASSES: list[dict[str, str]] = [
    {"id": "bacterial_spot", "name": "Bacterial spot", "kind": "Bacterial disease"},
    {"id": "early_blight", "name": "Early blight", "kind": "Fungal disease"},
    {"id": "late_blight", "name": "Late blight", "kind": "Oomycete disease"},
    {"id": "leaf_mold", "name": "Leaf mold", "kind": "Fungal disease"},
    {"id": "septoria_leaf_spot", "name": "Septoria leaf spot", "kind": "Fungal disease"},
    {"id": "spider_mites", "name": "Spider mite damage", "kind": "Pest damage"},
    {"id": "target_spot", "name": "Target spot", "kind": "Fungal disease"},
    {"id": "yellow_leaf_curl_virus", "name": "Tomato yellow leaf curl virus", "kind": "Viral disease"},
    {"id": "mosaic_virus", "name": "Tomato mosaic virus", "kind": "Viral disease"},
    {"id": "healthy", "name": "Healthy reference", "kind": "Healthy appearance"},
]

KNOWLEDGE: dict[str, dict[str, Any]] = {
    "bacterial_spot": {
        "cause": "Bacterial spot is caused by Xanthomonas bacteria. It can arrive on infected seed or transplants and spread through splashing water, handling wet plants and contaminated tools.",
        "pattern": "Small, dark, angular or water-soaked spots; spots may merge and leaves may yellow or drop.",
        "precautions": ["Avoid overhead irrigation and handling plants while foliage is wet.", "Disinfect pruning tools between affected plants and avoid working through wet rows.", "Remove heavily affected leaves and dispose of infected plant material away from the crop."],
        "prevention": ["Use clean seed and healthy transplants.", "Keep plants spaced for airflow and use mulch to reduce soil splash.", "Rotate away from tomato and pepper hosts where practical."],
        "urgency": "Monitor spread closely; bacterial spot can move quickly during wet weather.",
        "context_tags": ["wet", "rain", "humid"],
        "source": "Clemson Cooperative Extension; University of Maryland Extension"
    },
    "early_blight": {
        "cause": "Early blight is commonly associated with the fungus Alternaria solani. It survives in infected crop debris and spores can move with wind and splashing rain.",
        "pattern": "Larger brown lesions with concentric, target-like rings, often beginning on older lower leaves with surrounding yellowing.",
        "precautions": ["Remove badly affected lower leaves without working through wet foliage.", "Keep foliage dry: water at the soil line and avoid overhead watering.", "Mulch to reduce soil splash and keep fallen plant debris out of the bed."],
        "prevention": ["Rotate crops and remove volunteer tomato plants and infected residue.", "Maintain spacing and support vigorous, balanced plant growth.", "Use resistant or tolerant varieties when available."],
        "urgency": "Check whether the characteristic ring pattern is present before choosing a treatment.",
        "context_tags": ["wet", "rain", "humid"],
        "source": "University of Maryland Extension; Clemson Cooperative Extension"
    },
    "late_blight": {
        "cause": "Late blight is caused by Phytophthora infestans, an oomycete pathogen. It can spread rapidly in cool, wet conditions through airborne spores and water movement.",
        "pattern": "Large, irregular, dark or water-soaked patches that can expand quickly; pale or white growth may appear at lesion edges on the underside in humid conditions.",
        "precautions": ["Treat rapidly spreading water-soaked lesions as urgent and inspect nearby plants.", "Avoid handling wet foliage; clean tools and hands between plants.", "Keep suspect plants separate where possible and seek local plant-health confirmation promptly."],
        "prevention": ["Use healthy transplants and locally recommended resistant varieties.", "Avoid overhead irrigation and improve airflow.", "Remove and bag confirmed infected material; do not leave it in the field or home compost."],
        "urgency": "High priority: late blight can spread rapidly. Seek prompt confirmation from a local KVK or plant pathologist.",
        "context_tags": ["wet", "rain", "humid", "cool"],
        "source": "Clemson Cooperative Extension; TomatoAnswers tomato-leaf symptom guide"
    },
    "leaf_mold": {
        "cause": "Tomato leaf mold is caused by the fungus Passalora fulva. High humidity and poor air movement around foliage favour disease development.",
        "pattern": "Pale green or yellow patches on the upper surface, with olive, grey or velvety growth on the underside in humid conditions.",
        "precautions": ["Inspect the underside of leaves; the upper surface alone may not show the full pattern.", "Prune and remove affected lower foliage carefully.", "Reduce prolonged leaf wetness and improve air circulation."],
        "prevention": ["Space and train plants to improve airflow.", "Use drip or soil-level irrigation rather than wetting leaves.", "Remove crop debris at the end of the season and consider resistant varieties."],
        "urgency": "Review humidity and underside leaf growth before deciding on treatment.",
        "context_tags": ["humid", "wet"],
        "source": "Clemson Cooperative Extension"
    },
    "septoria_leaf_spot": {
        "cause": "Septoria leaf spot is caused by the fungus Septoria lycopersici. Spores can splash from infected debris and spread when foliage is repeatedly wetted.",
        "pattern": "Many small, round spots with dark margins and pale grey or tan centres; tiny dark specks may be visible in the centres, often on lower leaves first.",
        "precautions": ["Remove infected lower leaves and dispose of them away from the crop.", "Water at the base and avoid overhead irrigation.", "Mulch to reduce splash and avoid working among wet plants."],
        "prevention": ["Keep adequate spacing and remove volunteer tomato plants.", "Rotate crops and clear infected plant debris.", "Monitor lower leaves after rain or prolonged wet weather."],
        "urgency": "Wet weather can favour spread; monitor new growth and nearby plants.",
        "context_tags": ["wet", "rain", "humid"],
        "source": "University of Maryland Extension; Clemson Cooperative Extension"
    },
    "spider_mites": {
        "cause": "Spider mites are tiny sap-feeding arachnids, commonly including the two-spotted spider mite. Hot, dusty conditions and water-stressed plants can worsen damage.",
        "pattern": "Fine pale stippling across leaves, bronzing or yellowing, and sometimes delicate webbing, especially on leaf undersides.",
        "precautions": ["Use a hand lens to inspect leaf undersides for moving mites and eggs before treating.", "Avoid drought stress and reduce dust around the crop.", "Preserve beneficial predatory mites and insects."],
        "prevention": ["Check the underside of leaves regularly, especially in hot, dry weather.", "Keep soil moisture appropriate for the crop; do not overwater.", "If confirmed, use a targeted, locally labelled approach and protect natural enemies."],
        "urgency": "Confirm mites with a hand lens; stippling alone can have other causes.",
        "context_tags": ["hot", "dry", "water_stress"],
        "source": "UC Statewide Integrated Pest Management Program"
    },
    "target_spot": {
        "cause": "Target spot is associated with the fungus Corynespora cassiicola. Wet foliage and humid conditions can support infection and lesion development.",
        "pattern": "Small dark spots that enlarge into brown or grey lesions with concentric rings and sometimes yellow halos.",
        "precautions": ["Remove affected lower leaves and keep foliage as dry as practical.", "Avoid splash irrigation and disinfect tools after pruning.", "Check other leaves for similar ringed lesions."],
        "prevention": ["Improve plant spacing and airflow.", "Remove infected residue and manage volunteer host plants.", "Use clean planting material and follow local crop-rotation advice."],
        "urgency": "Compare lesion size and ring pattern with early blight; the two can look similar.",
        "context_tags": ["wet", "rain", "humid"],
        "source": "University of Florida IFAS; TomatoAnswers tomato-leaf symptom guide"
    },
    "yellow_leaf_curl_virus": {
        "cause": "Tomato yellow leaf curl virus is transmitted by whiteflies. Infection can cause curling, yellowing, smaller new leaves, stunting and flower drop.",
        "pattern": "Young leaves curl and become smaller, with yellow edges or general yellowing; the plant may become stunted.",
        "precautions": ["Inspect the undersides of leaves for whiteflies and immature stages.", "Avoid moving suspect transplants between plots.", "Separate suspect plants and seek confirmation before removing valuable plants."],
        "prevention": ["Use healthy transplants and locally adapted resistant varieties where available.", "Monitor whiteflies and use physical barriers or reflective mulch where suitable.", "Remove confirmed infected plants and manage volunteer host plants."],
        "urgency": "There is no curative spray for a virus; focus on confirmation and limiting vector spread.",
        "context_tags": ["whitefly", "warm"],
        "source": "NC State Extension"
    },
    "mosaic_virus": {
        "cause": "Tomato mosaic symptoms are associated with tobamoviruses such as Tomato mosaic virus. Virus can spread through contaminated hands, tools, plant contact and infected planting material.",
        "pattern": "Irregular light and dark green mottling; leaflets may be narrow, distorted or unevenly developed.",
        "precautions": ["Avoid touching healthy plants after handling a suspect plant until hands and tools are cleaned.", "Do not save seed from suspect plants.", "Seek confirmation because nutrient stress and other viruses can look similar."],
        "prevention": ["Use certified clean seed and healthy transplants.", "Clean tools and work from healthy rows toward suspect rows.", "Remove confirmed infected plants and manage crop residues."],
        "urgency": "Viruses have no direct curative treatment; confirm the cause before major action.",
        "context_tags": ["handling", "seed"],
        "source": "Clemson Cooperative Extension; TomatoAnswers tomato-leaf symptom guide"
    },
    "healthy": {
        "cause": "The photograph resembles the healthy tomato-leaf reference more than the listed disease references. This does not rule out early disease, pests, nutrient issues or root problems.",
        "pattern": "No strong visible disease pattern is established from this single leaf image.",
        "precautions": ["Continue checking both leaf surfaces and new growth.", "Look at several leaves from different parts of the plant.", "Record any new spots, curling or yellowing with a fresh photograph."],
        "prevention": ["Keep irrigation consistent with crop need and field conditions.", "Maintain airflow and field sanitation.", "Inspect regularly for early symptoms."],
        "urgency": "No disease pattern was clearly matched; keep monitoring rather than applying a treatment.",
        "context_tags": [],
        "source": "Farm Voice synthetic healthy-leaf reference illustration"
    }
}

SYMPTOM_PROFILES: dict[str, set[str]] = {
    "bacterial_spot": {"small_spots", "water_soaked", "yellowing"},
    "early_blight": {"rings", "yellowing", "wilting"},
    "late_blight": {"water_soaked", "wilting", "yellowing"},
    "leaf_mold": {"yellowing", "grey_growth"},
    "septoria_leaf_spot": {"small_spots", "yellowing"},
    "spider_mites": {"pale_stippling", "webbing", "yellowing"},
    "target_spot": {"rings", "small_spots", "yellowing"},
    "yellow_leaf_curl_virus": {"curling", "yellowing"},
    "mosaic_virus": {"mottling", "curling"},
    "healthy": set(),
}

SYMPTOM_LABELS: dict[str, str] = {
    "small_spots": "Small dark spots",
    "water_soaked": "Water-soaked patches",
    "rings": "Concentric / target-like rings",
    "yellowing": "Yellowing",
    "grey_growth": "Grey / olive growth underneath",
    "pale_stippling": "Fine pale stippling",
    "webbing": "Fine webbing",
    "curling": "Leaf curling",
    "mottling": "Light/dark green mottling",
    "wilting": "Wilting / drying",
}


class CropDoctorEngine:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.status: dict[str, Any] = {"state": "not_started", "ready": False, "completed": 0, "total": 20, "message": "Checking the bundled tomato reference library…"}
        self.worker: threading.Thread | None = None
        self.feature_cache: dict[str, dict[str, list[float]]] = {}
        self.references: list[dict[str, Any]] = []

    def start_preload(self) -> None:
        with self.lock:
            if self.status.get("ready") or (self.worker and self.worker.is_alive()):
                return
            self.status.update({"state": "loading", "message": "Checking bundled tomato reference images…"})
            self.worker = threading.Thread(target=self._prepare_library, daemon=True, name="FarmVoiceCropReferenceLoader")
            self.worker.start()

    def _prepare_library(self) -> None:
        if PIL_ERROR or Image is None:
            with self.lock:
                self.status.update({"state": "error", "ready": False, "message": f"Image-processing dependency unavailable: {PIL_ERROR or 'Pillow missing'}"})
            return

        REFERENCE_DIR.mkdir(parents=True, exist_ok=True)
        refs: list[dict[str, Any]] = []
        failures: list[str] = []
        count = 0

        for item in REFERENCE_CLASSES:
            original_path = REFERENCE_DIR / f"{item['id']}-01.webp"
            mirrored_path = REFERENCE_DIR / f"{item['id']}-02.webp"
            try:
                if not original_path.is_file():
                    raise FileNotFoundError(f"Bundled sample is missing: {original_path.name}")

                # Normalize the bundled original and regenerate its mirror locally.
                # The package is self-contained: first launch does not fetch images.
                with Image.open(original_path) as source:
                    source_format = source.format
                    source_size = source.size
                    base = ImageOps.exif_transpose(source).convert("RGB")
                    if min(base.size) < 96:
                        raise ValueError("Reference image resolution is too small")
                    base = ImageOps.fit(
                        base, (320, 320), method=Image.Resampling.LANCZOS,
                        centering=(0.5, 0.48)
                    )
                    # The packaged originals are already normalized WEBP files.
                    # Do not recompress them on every application launch.
                    if source_format != "WEBP" or source_size != (320, 320):
                        base.save(original_path, "WEBP", quality=90, method=6)

                # Mirrors are created once at packaging/first launch and then reused.
                # This avoids repeat lossy recompression across application launches.
                regenerate_mirror = not mirrored_path.is_file()
                if not regenerate_mirror:
                    try:
                        with Image.open(mirrored_path) as mirror_check:
                            regenerate_mirror = mirror_check.format != "WEBP" or mirror_check.size != (320, 320)
                            mirror_check.verify()
                    except Exception:
                        regenerate_mirror = True
                if regenerate_mirror:
                    ImageOps.mirror(base).save(mirrored_path, "WEBP", quality=90, method=6)

                # Verify both files before marking the pair as available.
                for view, path in ((1, original_path), (2, mirrored_path)):
                    with Image.open(path) as check_image:
                        check_image.verify()
                    refs.append({
                        "id": f"{item['id']}-{view:02d}",
                        "class_id": item["id"],
                        "name": item["name"],
                        "kind": item["kind"],
                        "view": "Reference view 1" if view == 1 else "Mirrored comparison view",
                        "src": f"assets/crop-references/{path.name}",
                        "path": str(path),
                    })
                    count += 1
                    with self.lock:
                        self.status.update({
                            "completed": count,
                            "message": f"Validating bundled references · {count} of 20 views"
                        })
            except Exception as exc:
                failures.append(f"{item['name']}: {str(exc)[:150]}")

        if len(refs) != 20:
            with self.lock:
                self.references = []
                self.status.update({
                    "state": "error",
                    "ready": False,
                    "completed": count,
                    "message": "The bundled reference library is incomplete or invalid. Re-extract the full Farm Voice ZIP and retry.",
                    "details": failures[:4],
                })
            return

        manifest = {
            "count": 20,
            "source_classes": 10,
            "source_type": "synthetic_ai_generated_reference_illustrations",
            "augmentation": "Each synthetic sample illustration has an original and horizontally mirrored view.",
            "attribution": DATASET_ATTRIBUTION,
            "source_page": None,
            "symptom_guide": SOURCE_PAGE,
            "guide_file": "disease-guide.json",
            "displayed_in_page": False,
            "generated_at": datetime.now(timezone.utc).isoformat(),
        }
        MANIFEST_PATH.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
        with self.lock:
            self.references = refs
            self.feature_cache.clear()
            self.status.update({
                "state": "ready",
                "ready": True,
                "completed": 20,
                "total": 20,
                "message": "20 bundled reference views ready · 10 synthetic tomato examples",
                "details": [],
            })

    def get_status(self) -> dict[str, Any]:
        with self.lock:
            snapshot = dict(self.status)
            if snapshot.get("ready") and len(self.references) == 20:
                snapshot["references"] = [
                    {k: ref[k] for k in ("id", "class_id", "name", "kind", "view", "src")}
                    for ref in self.references
                ]
            else:
                snapshot["references"] = []
            snapshot["model"] = MOBILE_MODEL.status() if MOBILE_MODEL is not None else {
                "state": "unavailable", "ready": False,
                "message": "The optional MobileNetV2 module is unavailable; tomato reference fallback may still be used.",
                "runs_locally": True, "images_uploaded_to_provider": False,
            }
            return snapshot

    @staticmethod
    def _histogram(channel: Any, bins: int) -> list[float]:
        hist = channel.histogram()
        step = max(1, 256 // bins)
        values = [float(sum(hist[i:i + step])) for i in range(0, 256, step)]
        total = sum(values) or 1.0
        return [v / total for v in values]

    @classmethod
    def _descriptor(cls, image: Any) -> dict[str, list[float]]:
        image = ImageOps.fit(image.convert("RGB"), (120, 120), method=Image.Resampling.LANCZOS)
        hsv = image.convert("HSV")
        h, s, v = hsv.split()
        gray = image.convert("L")
        edges = gray.filter(ImageFilter.FIND_EDGES)

        # Add a compact 3x3 spatial signature. Global histograms alone lose
        # lesion placement and local mottling; regional histograms preserve a
        # coarse layout while remaining deterministic and inexpensive on CPU.
        spatial: list[float] = []
        grid = 3
        channels = ((h, 8), (s, 8), (v, 8), (gray, 8), (edges, 8))
        region_scale = 1.0 / (grid * grid * len(channels))
        for row in range(grid):
            for col in range(grid):
                left = col * 40
                top = row * 40
                box = (left, top, left + 40, top + 40)
                for channel, bins in channels:
                    spatial.extend(value * region_scale for value in cls._histogram(channel.crop(box), bins))

        # These interpretable, low-compute descriptors are not learned
        # embeddings and must not be presented as trained-model confidence.
        return {
            "hue": cls._histogram(h, 18),
            "saturation": cls._histogram(s, 12),
            "value": cls._histogram(v, 12),
            "gray": cls._histogram(gray, 16),
            "edges": cls._histogram(edges, 12),
            "spatial": spatial,
        }

    @staticmethod
    def _intersection(a: list[float], b: list[float]) -> float:
        if len(a) != len(b):
            return 0.0
        return max(0.0, min(1.0, sum(min(x, y) for x, y in zip(a, b))))

    @classmethod
    def _similarity(cls, a: dict[str, list[float]], b: dict[str, list[float]]) -> float:
        parts = {
            "hue": 0.19,
            "saturation": 0.14,
            "value": 0.09,
            "gray": 0.14,
            "edges": 0.22,
            "spatial": 0.22,
        }
        score = sum(weight * cls._intersection(a[key], b[key]) for key, weight in parts.items())
        return round(score * 100.0, 1)

    def _reference_descriptor(self, ref: dict[str, Any]) -> dict[str, list[float]]:
        ref_id = ref["id"]
        if ref_id not in self.feature_cache:
            with Image.open(ref["path"]) as source:
                self.feature_cache[ref_id] = self._descriptor(source.convert("RGB"))
        return self.feature_cache[ref_id]

    @staticmethod
    def _date_parse(value: Any) -> datetime | None:
        if not value:
            return None
        try:
            return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        except (TypeError, ValueError):
            return None

    def _field_context(self, account_data: dict[str, Any]) -> dict[str, Any]:
        weather_cache = account_data.get("weather_cache") or {}
        weather = weather_cache.get("weather", weather_cache) if isinstance(weather_cache, dict) else {}
        current = weather.get("current", {}) if isinstance(weather, dict) else {}
        daily = weather.get("daily", {}) if isinstance(weather, dict) else {}
        today = str(current.get("time", datetime.now().isoformat()))[:10]
        current_temp = current.get("temperature_2m")
        humidity = current.get("relative_humidity_2m")
        current_rain = current.get("precipitation")
        daily_times = daily.get("time", []) if isinstance(daily, dict) else []
        rain_values = daily.get("precipitation_sum", []) if isinstance(daily, dict) else []
        past = [float(rain_values[i] or 0) for i, stamp in enumerate(daily_times) if i < len(rain_values) and str(stamp) < today]
        recent_rain = round(sum(past[-7:]), 1) if past else None

        soil_rows = account_data.get("weather_soil_history") or []
        cutoff = datetime.now(timezone.utc) - timedelta(days=30)
        clean_soil: list[tuple[datetime, float]] = []
        for row in soil_rows if isinstance(soil_rows, list) else []:
            if not isinstance(row, dict):
                continue
            stamp = self._date_parse(row.get("created_at") or row.get("timestamp"))
            value = row.get("soil_moisture")
            try:
                number = float(value)
            except (TypeError, ValueError):
                continue
            if not stamp or not 0 <= number <= 100:
                continue
            if stamp.tzinfo is None:
                stamp = stamp.replace(tzinfo=timezone.utc)
            if stamp >= cutoff:
                clean_soil.append((stamp, number))
        clean_soil.sort(key=lambda item: item[0])
        soil_context: dict[str, Any] = {"available": bool(clean_soil), "samples": len(clean_soil)}
        if clean_soil:
            vals = [v for _, v in clean_soil]
            soil_context.update({
                "latest_percent": round(vals[-1], 1), "average_30d_percent": round(sum(vals) / len(vals), 1),
                "minimum_30d_percent": round(min(vals), 1), "maximum_30d_percent": round(max(vals), 1),
                "trend": "rising" if len(vals) > 1 and vals[-1] - vals[0] > 5 else "falling" if len(vals) > 1 and vals[-1] - vals[0] < -5 else "broadly stable"
            })
        irrigation_events = account_data.get("irrigation_events") or []
        watering_cycles = account_data.get("watering_cycles") or []
        seven_days_ago = datetime.now(timezone.utc) - timedelta(days=7)
        recent_cycles = []
        for cycle in watering_cycles if isinstance(watering_cycles, list) else []:
            if not isinstance(cycle, dict):
                continue
            stamp = self._date_parse(cycle.get("started_at") or cycle.get("ended_at"))
            if stamp:
                if stamp.tzinfo is None:
                    stamp = stamp.replace(tzinfo=timezone.utc)
                if stamp >= seven_days_ago:
                    recent_cycles.append(cycle)
        recent_events = []
        for event in irrigation_events if isinstance(irrigation_events, list) else []:
            if not isinstance(event, dict):
                continue
            stamp = self._date_parse(event.get("timestamp") or event.get("created_at"))
            if stamp:
                if stamp.tzinfo is None:
                    stamp = stamp.replace(tzinfo=timezone.utc)
                if stamp >= seven_days_ago:
                    recent_events.append(event)
        recent_cycles.sort(key=lambda item: self._date_parse(item.get("started_at") or item.get("ended_at")) or datetime.min.replace(tzinfo=timezone.utc))
        recent_events.sort(key=lambda item: self._date_parse(item.get("timestamp") or item.get("created_at")) or datetime.min.replace(tzinfo=timezone.utc))
        last_cycle = recent_cycles[-1] if recent_cycles else {}
        irrigation_context = {
            "available": bool(recent_cycles or recent_events),
            "cycles_last_7d": len(recent_cycles),
            "events_last_7d": len(recent_events),
            "last_cycle_source": last_cycle.get("source") or last_cycle.get("mode"),
            "last_cycle_duration_minutes": (round(float(last_cycle.get("duration_seconds") or 0) / 60, 1) if last_cycle.get("duration_seconds") is not None else None),
            "last_event": (recent_events[-1].get("event") or recent_events[-1].get("type") if recent_events else None),
        }
        return {
            "weather": {
                "available": bool(current), "date": today if current else None,
                "temperature_c": current_temp, "relative_humidity_percent": humidity,
                "current_precipitation_mm": current_rain, "rainfall_previous_days_mm": recent_rain,
                "timezone": weather.get("timezone") if isinstance(weather, dict) else None
            },
            "soil": soil_context,
            "irrigation": irrigation_context,
        }

    @staticmethod
    def _context_interpretation(context: dict[str, Any]) -> list[str]:
        notes: list[str] = []
        weather = context["weather"]
        soil = context["soil"]
        irrigation = context["irrigation"]
        humidity = weather.get("relative_humidity_percent")
        rain = weather.get("rainfall_previous_days_mm")
        temp = weather.get("temperature_c")
        if humidity is not None and float(humidity) >= 80:
            notes.append("Recent weather data shows high relative humidity; this can prolong leaf wetness and favour some fungal or bacterial leaf problems.")
        if rain is not None and float(rain) >= 20:
            notes.append("The saved weather record shows notable rainfall in the preceding days; splash and prolonged leaf wetness may be relevant.")
        if temp is not None and float(temp) >= 30:
            notes.append("Recorded temperatures have been warm; inspect carefully for heat- or mite-related stress, but do not infer a pest from temperature alone.")
        if soil.get("available"):
            latest = soil.get("latest_percent")
            avg = soil.get("average_30d_percent")
            notes.append(f"Account soil history: latest {latest}% and 30-day average {avg}% from {soil.get('samples')} saved samples. This is contextual sensor history, not a direct disease test.")
        else:
            notes.append("No recent soil-moisture history was available in this account; the visual comparison is not supplemented by a soil trend.")
        if irrigation.get("available"):
            notes.append(f"Account irrigation history: {irrigation.get('cycles_last_7d')} watering cycles and {irrigation.get('events_last_7d')} recorded events in the last 7 days.")
        else:
            notes.append("No recent watering-cycle history was available in this account.")
        return notes

    @staticmethod
    def _model_crop_name(raw_crop: str) -> str:
        raw = str(raw_crop or "").strip()
        aliases = {
            "Apple": "Apple", "Blueberry": "Blueberry", "Cherry_(including_sour)": "Cherry",
            "Corn_(maize)": "Corn", "Grape": "Grape", "Orange": "Orange", "Peach": "Peach",
            "Pepper,_bell": "Bell pepper", "Potato": "Potato", "Raspberry": "Raspberry",
            "Soybean": "Soybean", "Squash": "Squash", "Strawberry": "Strawberry", "Tomato": "Tomato",
        }
        return aliases.get(raw, raw.replace("_", " ").strip())

    @staticmethod
    def _crop_normal(value: str) -> str:
        key = " ".join(str(value or "").casefold().replace("_", " ").replace("-", " ").split())
        aliases = {"bell pepper": "pepper", "pepper": "pepper", "maize": "corn", "corn maize": "corn", "chilli": "chilli"}
        return aliases.get(key, key)

    @staticmethod
    def _model_condition_name(raw_condition: str) -> str:
        value = str(raw_condition or "Unknown condition").replace("_", " ").replace("  ", " ").strip(" _")
        value = value.replace("Gray", "Gray")
        return value[:100]

    @staticmethod
    def _photo_quality(source: Any) -> dict[str, Any]:
        """Return cautious capture hints; they do not change the model score."""
        try:
            sample = source.convert("RGB").resize((128, 128), Image.Resampling.LANCZOS)
            gray = sample.convert("L")
            stats = ImageStat.Stat(gray)
            brightness = float(stats.mean[0])
            contrast = float(stats.stddev[0])
            edge_detail = float(ImageStat.Stat(gray.filter(ImageFilter.FIND_EDGES)).stddev[0])
            warnings: list[str] = []
            if brightness < 32:
                warnings.append("The photograph is quite dark; retake in soft daylight if possible.")
            elif brightness > 238:
                warnings.append("The photograph may be overexposed; avoid direct glare and strong backlight.")
            if contrast < 17:
                warnings.append("The image has low contrast; move closer and use a plain background.")
            if edge_detail < 6:
                warnings.append("Fine details look weak; hold the camera steady and tap to focus on the leaf.")
            return {
                "status": "Review capture" if warnings else "Basic capture checks passed",
                "warnings": warnings,
                "brightness": round(brightness, 1),
                "contrast": round(contrast, 1),
                "edge_detail": round(edge_detail, 1),
                "note": "These are simple image-quality heuristics, not a validated leaf detector. They do not change the model prediction.",
            }
        except Exception:
            return {"status": "Not measured", "warnings": [], "note": "Photo-quality hints were unavailable and did not affect screening."}

    def _mobile_model_report(
        self, predictions: list[dict[str, Any]], crop_type: str, symptoms: list[str],
        notes: str, account_data: dict[str, Any], preview_b64: str,
        photo_quality: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        if not predictions:
            raise RuntimeError("The local plant model returned no classes. Retry with a clearer leaf photograph.")
        parsed: list[dict[str, Any]] = []
        for item in predictions:
            raw_label = str(item.get("label") or "Unknown___Unknown")
            raw_crop, raw_condition = (raw_label.split("___", 1) + ["Unknown"])[:2] if "___" in raw_label else ("Unknown", raw_label)
            crop_name = self._model_crop_name(raw_crop)
            condition_name = self._model_condition_name(raw_condition)
            try:
                score = max(0.0, min(1.0, float(item.get("score") or 0.0)))
            except (TypeError, ValueError):
                score = 0.0
            parsed.append({
                "label": raw_label, "crop": crop_name, "condition": condition_name,
                "healthy": "healthy" in raw_condition.casefold(), "score": score,
                "calibrated": bool(item.get("calibrated", False)),
            })
        top = parsed[0]
        selected_crop = str(crop_type or "Auto").strip()
        selected_is_auto = selected_crop.casefold() in {"", "auto", "auto-detect", "detect automatically"}
        selected_unknown = (not selected_is_auto) and (selected_crop.casefold() == "other" or self._crop_normal(selected_crop) not in {
            "apple", "blueberry", "cherry", "corn", "grape", "orange", "peach", "pepper", "potato", "raspberry", "soybean", "squash", "strawberry", "tomato"
        })
        context = self._field_context(account_data)
        context_notes = self._context_interpretation(context)
        threshold = 0.50
        calibration_used = bool(top.get("calibrated"))
        crop_mismatch = not selected_is_auto and not selected_unknown and self._crop_normal(selected_crop) != self._crop_normal(top["crop"])
        high_enough = top["score"] >= threshold
        if selected_unknown:
            assessment = "Crop outside model coverage"
            title = f"{selected_crop or 'This crop'} is not covered by the model"
            detail = "This model only includes 14 crop types and 38 PlantVillage classes. No disease diagnosis has been assigned. Choose a supported crop or consult a local crop specialist."
        elif crop_mismatch:
            assessment = "Crop selection and model disagree"
            title = f"Please confirm the crop: model suggested {top['crop']}"
            detail = f"You selected {selected_crop}, but the model's leading class belongs to {top['crop']}. This may be a wrong crop selection or a model error. No disease diagnosis is asserted until the plant type is checked."
        elif not high_enough:
            assessment = "Model uncertain"
            title = "No reliable match from this photograph"
            detail = f"The model's leading candidate is {top['condition']} on {top['crop']} ({top['score'] * 100:.1f} model score), below the conservative {threshold * 100:.0f}% screening threshold. Retake a single-leaf close-up and compare the underside; do not treat this candidate as a diagnosis."
        elif top["healthy"]:
            assessment = "Healthy appearance match"
            title = f"{top['crop']} leaf appears healthy in this image"
            detail = "The model matched a healthy-leaf class above the screening threshold. This does not rule out early disease, pests, root problems or nutrient stress that are not visible in this photograph. Continue monitoring new growth and both leaf surfaces."
        else:
            assessment = "Possible disease-class match"
            title = f"Possible {top['condition']} pattern on {top['crop']}"
            detail = "The local image model matched this supported disease class above the conservative screening threshold. This is a screening result, not a confirmed pathogen diagnosis; similar symptoms can have different causes."

        tomato_id_aliases = {
            "bacterial spot": "bacterial_spot", "early blight": "early_blight", "late blight": "late_blight",
            "leaf mold": "leaf_mold", "septoria leaf spot": "septoria_leaf_spot",
            "spider mites two spotted spider mite": "spider_mites", "spider mites": "spider_mites",
            "target spot": "target_spot", "tomato yellow leaf curl virus": "yellow_leaf_curl_virus",
            "tomato mosaic virus": "mosaic_virus", "healthy": "healthy",
        }
        key = " ".join(top["condition"].casefold().replace("_", " ").split())
        tomato_knowledge_id = tomato_id_aliases.get(key) if top["crop"] == "Tomato" else None
        if selected_unknown or crop_mismatch:
            primary = {
                "id": "unconfirmed", "kind": "Not classified",
                "cause": "No disease class has been assigned because the crop selection is not supported or disagrees with the model's leading crop suggestion.",
                "pattern": "Confirm the plant species first, then repeat the assessment with a supported crop selection.",
                "precautions": ["Do not apply crop-specific treatment from this result.", "Check the plant label or ask a local agricultural extension officer to confirm the crop."],
                "prevention": ["Keep the photograph and field notes for comparison after the crop is confirmed."],
                "urgency": "No diagnosis has been made. Confirm the crop before acting.",
            }
            sources = []
        elif tomato_knowledge_id and tomato_knowledge_id in KNOWLEDGE:
            primary = {"id": tomato_knowledge_id, **{k: v for k, v in KNOWLEDGE[tomato_knowledge_id].items() if k != "context_tags"}}
            sources = SOURCE_LINKS.get(tomato_knowledge_id, [])
        elif top["healthy"]:
            primary = {
                "id": "healthy", "kind": "Healthy appearance class",
                "cause": f"The classifier matched its {top['crop']} healthy-leaf category. This is based on the visible photograph and cannot rule out issues outside the model's label set.",
                "pattern": "No strong disease pattern was selected by the classifier in this image. Inspect both sides of several leaves and monitor new growth.",
                "precautions": ["Do not apply pesticide solely because of this image assessment.", "Inspect several leaves and the whole plant for pests, spots, curling or nutrient symptoms."],
                "prevention": ["Maintain appropriate irrigation and field hygiene.", "Keep monitoring new growth and record changes with follow-up photographs."],
                "urgency": "No clear disease class was selected; continue routine monitoring and seek local guidance if symptoms appear.",
            }
            sources = []
        else:
            primary = {
                "id": top["label"], "kind": "PlantVillage disease class",
                "cause": f"The model's supported class label is {top['condition']} for {top['crop']}. The class name alone does not verify the pathogen in your field; visual look-alikes and mixed conditions are possible.",
                "pattern": f"Compare the visible leaf pattern with crop-specific extension guidance for {top['condition']}. Check the upper and lower leaf surfaces and inspect more than one leaf.",
                "precautions": ["Photograph the affected area and the full plant before changing management.", "Avoid unnecessary pesticide use until the issue is confirmed.", "Separate suspect leaves from healthy samples and clean tools after handling affected plants."],
                "prevention": ["Use healthy planting material and maintain crop sanitation.", "Keep irrigation appropriate to the crop and reduce avoidable leaf wetness.", "Seek crop-specific local advice for confirmed treatment options."],
                "urgency": "Use this as a screening clue only. Confirm the class and any treatment with your local KVK, PAU or qualified plant-health professional.",
            }
            sources = []

        matches = [{
            "id": item["label"], "name": f"{item['crop']} · {item['condition']}",
            "kind": "Healthy class" if item["healthy"] else "Plant disease class",
            "model_score": round(item["score"] * 100, 1),
            "score_percent": round(item["score"] * 100, 1),
            "crop": item["crop"], "condition": item["condition"],
        } for item in parsed[:3]]
        selected_labels = [SYMPTOM_LABELS[s] for s in symptoms if s in SYMPTOM_LABELS]
        return {
            "id": f"crop-{int(time.time() * 1000)}", "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "supported": True, "model_backend": "mobilenetv2", "model_name": "MobileNetV2 v1.1 · PlantDoc fine-tuned · 38 classes",
            "crop_type": top["crop"] if selected_is_auto else selected_crop,
            "crop_detected": top["crop"], "crop_requested": selected_crop,
            "title": title, "assessment": assessment, "assessment_detail": detail,
            "matches": matches, "primary_condition": primary,
            "field_context": context, "context_notes": context_notes,
            "photo_quality": photo_quality or {"status": "Not measured", "warnings": []},
            "symptoms_selected": selected_labels,
            "symptom_support": {"selected": selected_labels, "top_match_count": None, "top_match_total": len(selected_labels), "note": "Symptoms are user-reported context. They do not alter the model's image-classification scores."},
            "field_notes": str(notes or "")[:800], "image_preview_data": f"data:image/jpeg;base64,{preview_b64}",
            "sources": sources,
            "method": ("Local MobileNetV2 v1.1 classifier using the publisher's single-leaf image processor and PlantDoc validation temperature calibration. " if calibration_used else "Local MobileNetV2 v1.1 classifier using the publisher's single-leaf image processor; calibration metadata was unavailable. ") + "Farm weather, soil and irrigation records are reviewed separately; they do not change the image model output.",
            "model_calibrated": calibration_used,
            "model_threshold": threshold, "model_score": round(top["score"] * 100, 1),
            "model_warning": "The model publisher cites 137/284 (48.2%) in its v1.1 mixed PlantDoc/real-photo evaluation. Its current card also reports a separate later 25-photo field/web run at 16.0% top-1. These are different evaluations, not a guarantee for phone-camera photos or your farm. Only 27 of 38 classes received PlantDoc fine-tuning. Use the result as a screening clue and confirm important cases with a local agricultural expert.",
            "reference_attribution": None,
        }

    def diagnose(self, image_bytes: bytes, crop_type: str, symptoms: list[str], notes: str, account_data: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            refs = list(self.references)
            ready = bool(self.status.get("ready"))
        if Image is None:
            raise RuntimeError(f"Image processing is unavailable: {PIL_ERROR or 'Pillow missing'}")
        try:
            with Image.open(io.BytesIO(image_bytes)) as opened:
                source = ImageOps.exif_transpose(opened).convert("RGB")
                width, height = source.size
                if width < 120 or height < 120:
                    raise ValueError("Use a clearer image at least 120 × 120 pixels.")
                if width * height > 30_000_000:
                    raise ValueError("Image dimensions are too large. Use a smaller image.")
                stats = ImageStat.Stat(source.resize((64, 64)))
                brightness = sum(stats.mean[:3]) / 3
                if brightness < 18:
                    raise ValueError("The photograph is too dark. Retake it in natural light.")
                photo_quality = self._photo_quality(source)
                # Keep only a small preview in account history; the original upload is not retained.
                preview = ImageOps.fit(source, (224, 224), method=Image.Resampling.LANCZOS, centering=(0.5, 0.48))
                preview_buffer = io.BytesIO()
                preview.save(preview_buffer, "JPEG", quality=58, optimize=True, progressive=True)
                preview_b64 = base64.b64encode(preview_buffer.getvalue()).decode("ascii")
                # The trained local model is primary when installed. It always runs offline.
                if MOBILE_MODEL is not None:
                    try:
                        predictions = MOBILE_MODEL.predict(source, top_k=5)
                        if predictions:
                            return self._mobile_model_report(predictions, crop_type, symptoms, notes, account_data, preview_b64, photo_quality)
                    except Exception:
                        # Optional model errors never take down the account or hardware dashboard.
                        pass
                # Histogram fallback remains only for explicitly selected tomato leaves.
                effective_crop = str(crop_type or "Tomato").strip()
                if effective_crop.casefold() not in {"tomato", "auto"}:
                    return {
                        "supported": False,
                        "message": "The optional 38-class MobileNetV2 model is not installed or could not be loaded. The bundled visual-reference fallback covers tomato only. Run Install_Crop_AI_Model.bat, or select Tomato for the limited reference comparison.",
                        "crop_type": effective_crop,
                    }
                if not ready or len(refs) != 20:
                    raise RuntimeError("The tomato reference fallback is not ready. Re-extract the complete Farm Voice ZIP and retry.")
                if effective_crop.casefold() == "auto":
                    return {"supported": False, "message": "Automatic crop identification requires the optional MobileNetV2 model. Run Install_Crop_AI_Model.bat first, then choose Auto-detect.", "crop_type": "Auto"}
                query_image = ImageOps.fit(source, (320, 320), method=Image.Resampling.LANCZOS, centering=(0.5, 0.48))
                descriptor = self._descriptor(query_image)
        except ValueError:
            raise
        except RuntimeError:
            raise
        except Exception as exc:
            raise ValueError(f"Could not read this image. Choose a JPG, PNG or WEBP photo. ({exc})") from exc

        class_best: dict[str, float] = {}
        class_info: dict[str, dict[str, Any]] = {}
        for ref in refs:
            score = self._similarity(descriptor, self._reference_descriptor(ref))
            class_id = ref["class_id"]
            if score > class_best.get(class_id, -1):
                class_best[class_id] = score
                class_info[class_id] = ref
        ranked = sorted(class_best.items(), key=lambda item: item[1], reverse=True)
        selected_symptoms = {s for s in symptoms if s in SYMPTOM_LABELS}
        matches = []
        for class_id, score in ranked[:3]:
            meta = next(x for x in REFERENCE_CLASSES if x["id"] == class_id)
            expected = SYMPTOM_PROFILES.get(class_id, set())
            matches.append({
                "id": class_id, "name": meta["name"], "kind": meta["kind"],
                "similarity_index": round(score, 1), "score_percent": round(score, 1),
                "symptom_support_count": len(selected_symptoms & expected),
                "symptom_support_total": len(selected_symptoms),
            })
        top_id = ranked[0][0]
        top = KNOWLEDGE[top_id]
        gap = round(ranked[0][1] - ranked[1][1], 1) if len(ranked) > 1 else 0.0
        if ranked[0][1] < 45:
            assessment = "Weak visual resemblance"
            assessment_detail = "The photograph has only a weak resemblance to the available synthetic reference views. Do not rely on the first match; compare the leaf manually and consider nutrient, water, chemical or other causes outside this library."
        elif top_id == "healthy" and gap >= 3.0:
            assessment = "Healthy reference match"
            assessment_detail = "The photograph most closely resembles the bundled healthy tomato-leaf illustration. This cannot rule out early disease, pests, nutrient stress or root problems that are not visible in this photograph."
        elif gap < 3.0:
            assessment = "Several references look similar"
            assessment_detail = "The leading synthetic reference is close to the next match. The visual evidence is ambiguous; check the underside, whole-plant pattern and symptom history before acting."
        else:
            assessment = "Closest synthetic reference"
            assessment_detail = "This is the closest synthetic reference illustration, not a trained-model result, calibrated disease probability or confirmed pathogen diagnosis."

        context = self._field_context(account_data)
        context_notes = self._context_interpretation(context)
        if top_id == "healthy" and assessment == "Healthy reference match":
            title = "Healthy leaf appearance resembles the reference"
        elif top_id == "healthy":
            title = "No clear disease pattern matched"
        elif assessment == "Weak visual resemblance":
            title = "No clear match in the synthetic reference library"
        else:
            title = f"Possible visual reference: {matches[0]['name']}"
        return {
            "id": f"crop-{int(time.time() * 1000)}", "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "crop_type": "Tomato", "crop_detected": "Tomato", "title": title,
            "assessment": assessment, "assessment_detail": assessment_detail, "matches": matches,
            "primary_condition": {"id": top_id, **{k: v for k, v in top.items() if k != "context_tags"}},
            "field_context": context, "context_notes": context_notes,
            "photo_quality": photo_quality,
            "symptoms_selected": [SYMPTOM_LABELS[s] for s in symptoms if s in SYMPTOM_LABELS],
            "symptom_support": {
                "selected": [SYMPTOM_LABELS[s] for s in sorted(selected_symptoms)],
                "top_match_count": len(selected_symptoms & SYMPTOM_PROFILES.get(top_id, set())),
                "top_match_total": len(selected_symptoms),
                "note": "Checklist alignment is descriptive support; it does not change the image-only reference ranking."
            },
            "field_notes": str(notes or "")[:800],
            "image_preview_data": f"data:image/jpeg;base64,{preview_b64}",
            "reference_attribution": DATASET_ATTRIBUTION,
            "sources": SOURCE_LINKS.get(top_id, []),
            "method": "Local synthetic-image reference comparison · colour, luminance, edge-texture and 3×3 spatial histograms. Install the optional MobileNetV2 model for multi-crop screening.",
            "supported_crop": "Tomato", "model_backend": "synthetic_reference_fallback",
        }


ENGINE = CropDoctorEngine()
