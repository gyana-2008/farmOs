from __future__ import annotations

import re
import subprocess
import json
import sqlite3
import tempfile
import sys
from datetime import datetime, timedelta, timezone
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FRONTEND = ROOT / "frontend"

class DocumentParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ids: list[str] = []
        self.local_assets: list[str] = []
        self.visible_text: list[str] = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if attrs.get("id"):
            self.ids.append(attrs["id"])
        for key in ("src", "href"):
            value = attrs.get(key, "")
            if value and not value.startswith(("http://", "https://", "#", "mailto:", "data:")):
                if value.endswith((".js", ".css", ".svg", ".webp", ".png", ".jpg", ".jpeg", ".woff", ".woff2")):
                    self.local_assets.append(value.split("?")[0])

    def handle_data(self, data):
        self.visible_text.append(data)


def check(condition: bool, message: str):
    if not condition:
        raise AssertionError(message)
    print(f"PASS  {message}")

html = (FRONTEND / "index.html").read_text(encoding="utf-8")
auth = (FRONTEND / "auth.js").read_text(encoding="utf-8")
app = (FRONTEND / "app.js").read_text(encoding="utf-8")
weather = (FRONTEND / "weather.js").read_text(encoding="utf-8")
crop_js = (FRONTEND / "crop-doctor.js").read_text(encoding="utf-8")
crop_engine = (ROOT / "crop_doctor_engine.py").read_text(encoding="utf-8")
server = (ROOT / "local_hardware.py").read_text(encoding="utf-8")
firmware = (ROOT / "firmware" / "FarmVoice_ESP32_Controller.ino").read_text(encoding="utf-8")
parser = DocumentParser()
parser.feed(html)

counts = Counter(parser.ids)
check(not [key for key, count in counts.items() if count > 1], "HTML IDs are unique")
missing_assets = [asset for asset in parser.local_assets if not (FRONTEND / asset).is_file()]
check(not missing_assets, f"Local HTML assets exist ({len(parser.local_assets)} references checked)")

all_ids = set(parser.ids)
auth_refs = set(re.findall(r"\$\(['\"]([^'\"]+)['\"]\)", auth))
check(not (auth_refs - all_ids), "All authentication DOM references resolve")
weather_refs = set(re.findall(r"\$\(['\"]([^'\"]+)['\"]\)", weather))
check(not (weather_refs - all_ids), "All weather DOM references resolve")

for name in ("auth.js", "app.js", "weather.js", "crop-doctor.js", "farm-assistant.js", "sw.js"):
    result = subprocess.run(["node", "--check", str(FRONTEND / name)], capture_output=True, text=True)
    check(result.returncode == 0, f"JavaScript syntax: {name}")

compile(server, str(ROOT / "local_hardware.py"), "exec")
compile((ROOT / "backend" / "app.py").read_text(encoding="utf-8"), str(ROOT / "backend" / "app.py"), "exec")
compile(crop_engine, str(ROOT / "crop_doctor_engine.py"), "exec")
compile((ROOT / "crop_mobilenet.py").read_text(encoding="utf-8"), str(ROOT / "crop_mobilenet.py"), "exec")
compile((ROOT / "install_crop_ai_model.py").read_text(encoding="utf-8"), str(ROOT / "install_crop_ai_model.py"), "exec")
check(True, "Python source compiles: local_hardware, backend, Crop Doctor engine/model and installer")

for route in ("/local-api/auth/signup", "/local-api/auth/login", "/local-api/auth/session", "/local-api/auth/logout", "/local-api/auth/profile", "/local-api/auth/password", "/local-api/account/data", "/local-api/crop/references", "/local-api/crop/history", "/local-api/crop/diagnose"):
    check(route in server, f"Local account endpoint exists: {route}")
check("pbkdf2_hmac(\"sha256\"" in server and "PASSWORD_ITERATIONS = 310_000" in server, "Passwords use salted PBKDF2-HMAC-SHA256")
check("DATA_DIR = _farmvoice_data_directory()" in server and "LOCALAPPDATA" in server and "LEGACY_DATABASE_PATH" in server, "Account database persists outside the extracted ZIP under the per-user FarmVoice directory")
check("SESSION_REMEMBER_SECONDS = 14 * 24 * 60 * 60" in server and 'id="rememberSignin" type="checkbox" checked' in html and 'id="rememberSignup" type="checkbox" checked' in html, "Remember-me sessions default on for up to 14 days")
check("password_hash TEXT NOT NULL" in server and "password_salt TEXT NOT NULL" in server and "password_plain" not in server.lower(), "Account schema stores salted password hashes, not plaintext passwords")
check("HttpOnly" in server and "SameSite=Strict" in server, "Session cookie uses HttpOnly and SameSite=Strict")
check("account_id TEXT PRIMARY KEY REFERENCES accounts(id)" in server, "Farm data is keyed to the owning account")
check("farmvoice:account:${owner}:${key}" in auth, "Browser record keys are scoped to the signed-in account")
check("farmvoice:accountdata:loaded" in app and "scheduleAccountDataSync" in app, "Account records hydrate and sync with the local service")
check("REFERENCE_CLASSES" in crop_engine and len(re.findall(r"\{\"id\": \"(?:bacterial_spot|early_blight|late_blight|leaf_mold|septoria_leaf_spot|spider_mites|target_spot|yellow_leaf_curl_virus|mosaic_virus|healthy)\"", crop_engine)) >= 10, "Crop Doctor includes ten named tomato reference classes")
check("synthetic examples" in crop_engine and "mirrored comparison view" in crop_engine.lower(), "Synthetic reference provenance and mirrored-view augmentation are documented")
check("urllib.request" not in crop_engine, "Reference library preparation has no first-run remote image dependency")
ref_dir = FRONTEND / "assets" / "crop-references"
expected_ref_files = {
    f"{class_id}-{view:02d}.webp"
    for class_id in ("bacterial_spot", "early_blight", "late_blight", "leaf_mold", "septoria_leaf_spot", "spider_mites", "target_spot", "yellow_leaf_curl_virus", "mosaic_virus", "healthy")
    for view in (1, 2)
}
actual_ref_files = {path.name for path in ref_dir.glob("*.webp")}
check(actual_ref_files == expected_ref_files, "All 20 bundled tomato reference WebP files are present")
manifest_data = json.loads((ref_dir / "manifest.json").read_text(encoding="utf-8"))
check(manifest_data.get("count") == 20 and manifest_data.get("source_classes") == 10 and manifest_data.get("source_type") == "synthetic_ai_generated_reference_illustrations", "Bundled reference manifest identifies 10 synthetic source examples and 20 views")
check("GPIO34" in firmware and "SOIL_PIN = 34" in firmware and "STATUS_LED_PIN = 2" in firmware, "Current ESP32 sketch uses GPIO34 for soil input and GPIO2 for status LED")
check("GPIO18" in firmware and "LCD_SDA_PIN = 21" in firmware and "LCD_SCL_PIN = 22" in firmware and "PUMP_PIN = 25" in firmware, "Current ESP32 sensor and pump pins are preserved")
check("ESP32_SENSOR_REFERENCE.md" in (ROOT / "README.md").read_text(encoding="utf-8"), "ESP32 sensor wiring reference is included in the release documentation")
check("weather_soil_history" in crop_engine and "watering_cycles" in crop_engine and "weather_cache" in crop_engine, "Crop Doctor consumes account weather, soil and irrigation context")
check("crop_diagnoses" in server and "CROP_DOCTOR_ENGINE.diagnose" in server, "Crop Doctor reports are persisted under the signed-in account")
check("syncAccountDataNow" in app and "syncAccountDataNow" in crop_js, "Fresh account weather / soil / irrigation records sync before assessment")
check("Run leaf assessment" in html and "Offline plant screening model" in html and "id=\"page-assistant\"" in html, "Crop Doctor camera workflow and separate Farm Assistant page remain present")
check("cd-reference-section" not in html and "cropReferenceGrid" not in html, "Lower reference-image gallery is removed from the Crop Doctor page")
check("model service is connected" not in html.lower() and "later integration" not in html.lower(), "Crop Doctor no longer advertises a missing model integration")
check("similarity_index" in crop_engine and "calibrated disease probability" in crop_engine, "Tomato fallback similarity index is distinguished from disease probability")
model_source = (ROOT / "crop_mobilenet.py").read_text(encoding="utf-8")
check('MODEL_REVISION = "v1.1"' in model_source and "calibration.json" in model_source and "FIELD_SCREEN_THRESHOLD = 0.50" in model_source, "MobileNetV2 v1.1 is pinned and uses PlantDoc temperature calibration plus the published 0.50 abstention threshold")
check("AutoImageProcessor.from_pretrained" in model_source and "softmax(logits / float(self._temperature)" in model_source and "ImageOps.mirror" not in model_source, "Model uses its bundled single-image processor and calibrated logits, without unvalidated view ensembling")
check('"images_uploaded_to_provider": False' in model_source and "local_files_only=True" in model_source, "Model inference uses local weights and does not upload camera images to a provider")
check('"huggingface_hub>=0.34,<1.0"' in (ROOT / "Install_Crop_AI_Model.bat").read_text(encoding="utf-8"), "Optional Windows installer pins compatible Hugging Face Hub dependency range")
check("Healthy reference match" in crop_engine and "Healthy leaf appearance resembles the reference" in crop_engine, "A strong healthy-reference match receives a clear but qualified healthy-appearance result")
check("SYMPTOM_PROFILES" in crop_engine and "symptom_support" in crop_engine and "image-only reference ranking" in crop_engine, "Selected symptoms are reported as transparent support without silently altering the visual rank")
check("def _photo_quality" in crop_engine and "photo_quality" in crop_js and "do not change the model score" in crop_engine, "Crop Doctor reports basic photo-quality hints without changing the model prediction")
guide = json.loads((ref_dir / "disease-guide.json").read_text(encoding="utf-8"))
check(len(guide.get("classes", [])) == 10 and all(x.get("cause") and x.get("visual_pattern") and x.get("precautions") and x.get("prevention") for x in guide["classes"]), "Bundled disease guide includes causes, visual patterns, precautions and prevention for all ten classes")
check("CROP DOCTOR · DARK FROSTED GLASS SKIN" in (FRONTEND / "crop-doctor.css").read_text(encoding="utf-8"), "Dark frosted-glass styling is scoped to Crop Doctor")
check("grid-column: 1 / -1" in (FRONTEND / "crop-doctor.css").read_text(encoding="utf-8"), "Crop Doctor result details span the full width below the report header")
assistant_js = (FRONTEND / "farm-assistant.js").read_text(encoding="utf-8")
check("topicCount: GUIDE.length" in assistant_js and assistant_js.count("id: '") == 50, "Farm Assistant bundles exactly 50 local guidance topics")
check("Local topic guide ready" in html and "LOCAL FIELD GUIDE · 50 TOPICS" in html and "SERVER-SIDE KEY" not in html, "Farm Assistant describes the offline guide accurately")
check("Gemini-powered assistant" not in html and "AI SERVICE NOT CONFIGURED" not in html, "Visible assistant copy does not claim a connected generative AI service")
assistant_test = """global.window = {}; require('./frontend/farm-assistant.js'); const tests = [
['yellow leaves','leaf_yellowing'],['bacterial spot','bacterial_spot'],['early blight','early_blight'],['late blight','late_blight'],['septoria leaf spot','septoria'],['leaf mold','leaf_mold'],['spider mites','spider_mites'],['tomato yellow leaf curl','yellow_leaf_curl'],['tomato mosaic virus','mosaic_virus'],['healthy leaf','healthy_leaf'],['plant is wilting','wilting'],['powdery mildew','powdery_mildew'],['holes in leaves','leaf_holes'],['nitrogen deficiency','nitrogen'],['potassium deficiency','potassium'],['blossom end rot','blossom_end_rot'],['tomato fruit cracking','fruit_cracking'],['improve soil structure','soil_structure'],['soil pH','soil_ph'],['soil test','soil_test'],['mulching','mulch'],['watering schedule','watering_schedule'],['overwatering','overwatering'],['drip irrigation','drip_irrigation'],['irrigate after rain','rain_irrigation'],['calibrate soil sensor','sensor_calibration'],['30% 80%','auto_thresholds'],['high humidity','humidity_disease'],['heat stress','heat_stress'],['crop rotation','crop_rotation'],['aphids on shoots','aphids'],['whiteflies','whiteflies'],['thrips','thrips'],['leaf miner trails','leaf_miner'],['fruit borer','fruit_borer'],['root knot nematode','root_knot'],['fusarium wilt','fusarium_wilt'],['bacterial wilt','bacterial_wilt'],['root rot','root_rot'],['anthracnose fruit lesions','anthracnose'],['sunscald','sunscald'],['blossom drop','blossom_drop'],['phosphorus deficiency','phosphorus'],['magnesium deficiency','magnesium'],['iron deficiency','iron'],['damping off','damping_off'],['transplant shock','transplant_shock'],['salinity','salinity'],['compost and organic matter','organic_matter'],['pesticide safety','pesticide_safety']
]; for (const [q,id] of tests) { const r=window.FarmVoiceAssistant.getAnswer(q,{}); if (!r.matched || r.id !== id) process.exit(1); } if (window.FarmVoiceAssistant.topicCount !== 50) process.exit(1);"""
assistant_result = subprocess.run(["node", "-e", assistant_test], cwd=ROOT, capture_output=True, text=True)
check(assistant_result.returncode == 0, "All 50 Farm Assistant topic queries return their expected local guide entries")
check("symptoms_selected" in crop_js and "symptom_support" in crop_js and "PlantVillage dataset" not in crop_js, "Crop Doctor reports symptom support and does not misattribute synthetic images")
sw_text = (FRONTEND / "sw.js").read_text(encoding="utf-8")
check("farmvoice-field-v23-mobilenetv2-v11-assistant50" in sw_text, "Service-worker cache version updated for layout and Farm Assistant changes")
check("farm-assistant.js" in sw_text, "Service worker precaches the local Farm Assistant guide")
check(all(name in sw_text for name in expected_ref_files) and "disease-guide.json" in sw_text, "Service worker precaches all 20 bundled reference images and disease guide")
check("farmvoice_weather_location_v1" in auth and "farmvoice_weather_soil_history_v1" in auth, "Legacy weather data is migrated into the first account")
check("MobileNetV2 v1.1" in (FRONTEND / "crop-doctor.js").read_text(encoding="utf-8"), "Crop Doctor status describes the pinned local model revision")
check(not re.search(r"\b(demo|mock|simulated)\b", " ".join(parser.visible_text), re.I), "No demo/mock wording appears in visible page text")
check(not re.search(r"\b(demo|mock|simulated)\b", auth, re.I), "Authentication script contains no demo-provider flow")
check("/local-api/" in (FRONTEND / "sw.js").read_text(encoding="utf-8") and "return;" in (FRONTEND / "sw.js").read_text(encoding="utf-8"), "Service worker bypasses local authenticated API routes")

check("DEFAULT_START_THRESHOLD = 30" in firmware and "DEFAULT_STOP_THRESHOLD = 80" in firmware, "ESP32 AUTO thresholds remain 30% / 80%")
check("MANUAL_OVERRIDE_MS = 10000UL" in firmware, "ESP32 manual override remains 10 seconds")
check("auto_v7\", true" in firmware, "ESP32 automatic irrigation defaults enabled on new preference namespace")

try:
    import tinycss2
    css_files = list(FRONTEND.glob("*.css"))
    errors = []
    for css_path in css_files:
        for token in tinycss2.parse_stylesheet(css_path.read_text(encoding="utf-8"), skip_whitespace=True, skip_comments=True):
            if token.type == "error":
                errors.append((css_path.name, token.message))
    check(not errors, f"CSS parses without errors ({len(css_files)} files)")
except ImportError:
    print("INFO  tinycss2 unavailable; CSS parser check skipped")

# Exercise persistence migration with an isolated temporary SQLite database.
sys.path.insert(0, str(ROOT))
import local_hardware as hardware_module
with tempfile.TemporaryDirectory(prefix="farmvoice-migration-test-") as tmp:
    base = Path(tmp)
    legacy = base / "old-project" / "data" / "farmvoice.sqlite3"
    target = base / "profile" / "FarmVoice" / "farmvoice.sqlite3"
    legacy.parent.mkdir(parents=True)
    conn = sqlite3.connect(legacy)
    conn.execute("CREATE TABLE migration_probe (value TEXT NOT NULL)")
    conn.execute("INSERT INTO migration_probe(value) VALUES (?)", ("persistent-account-data",))
    conn.commit(); conn.close()
    hardware_module.DATA_DIR = target.parent
    hardware_module.DATABASE_PATH = target
    hardware_module.LEGACY_DATABASE_PATH = legacy
    hardware_module._data_migration_done = False
    hardware_module._ensure_persistent_data_directory()
    migrated = sqlite3.connect(target)
    value = migrated.execute("SELECT value FROM migration_probe").fetchone()[0]
    integrity = migrated.execute("PRAGMA integrity_check").fetchone()[0]
    migrated.close()
    check(value == "persistent-account-data" and integrity == "ok", "Legacy project-local account DB migrates safely to stable user data directory")

# Exercise a temporary v1.1 calibration artifact and stubbed CPU model output.
import crop_mobilenet as mobile_module
with tempfile.TemporaryDirectory(prefix="farmvoice-calibration-test-") as tmp:
    cal_path = Path(tmp) / "calibration.json"
    cal_path.write_text(json.dumps({"temperature": 0.8845188130635788}), encoding="utf-8")
    model_probe = mobile_module.MobileNetV2PlantModel()
    model_probe._load_calibration(Path(tmp))
    check(model_probe._calibration_loaded and abs(model_probe._temperature - 0.8845188130635788) < 1e-12, "Publisher's PlantDoc validation temperature is read from calibration.json")
try:
    import torch
    from PIL import Image
    from types import SimpleNamespace
    class _FakeModel:
        config = SimpleNamespace(id2label={0: "Tomato___Early_blight", 1: "Tomato___healthy"})
        def __call__(self, **kwargs):
            return SimpleNamespace(logits=torch.tensor([[2.5, 0.5]], dtype=torch.float32))
    model_probe._model = _FakeModel()
    model_probe._processor = lambda images, return_tensors: {"pixel_values": torch.zeros((1, 3, 224, 224))}
    model_probe._torch = torch
    test_pred = model_probe.predict(Image.new("RGB", (224, 224), (80, 150, 60)), top_k=2)
    check(len(test_pred) == 2 and test_pred[0]["label"] == "Tomato___Early_blight" and test_pred[0]["calibrated"], "MobileNetV2 inference adapter returns calibrated top classes from a single RGB photo")
except ImportError:
    print("INFO  torch/Pillow unavailable; stubbed model-output test skipped")

import crop_doctor_engine as crop_module
# Keep fixture tests deterministic even if a developer already installed the optional model.
_original_mobile_model = crop_module.MOBILE_MODEL
crop_module.MOBILE_MODEL = None
crop_module.ENGINE.start_preload()
if crop_module.ENGINE.worker:
    crop_module.ENGINE.worker.join(timeout=30)
status = crop_module.ENGINE.get_status()
check(status.get("ready") is True and status.get("completed") == 20, "Crop Doctor prepares all 20 bundled reference views offline")
for item in crop_module.REFERENCE_CLASSES:
    sample_path = crop_module.REFERENCE_DIR / f"{item['id']}-01.webp"
    result = crop_module.ENGINE.diagnose(sample_path.read_bytes(), "Tomato", [], "", {})
    check(bool(result.get("matches")) and result["matches"][0]["id"] == item["id"],
          f"Exact bundled sample ranks its own class first: {item['name']}")
    if item["id"] == "healthy":
        check(result.get("assessment") == "Healthy reference match" and "Healthy leaf appearance" in result.get("title", ""),
              "Exact healthy reference returns a qualified healthy-appearance result")
unsupported = crop_module.ENGINE.diagnose((crop_module.REFERENCE_DIR / "healthy-01.webp").read_bytes(), "Potato", [], "", {})
check(unsupported.get("supported") is False, "Unsupported crops are not assigned tomato disease labels")
now = datetime.now(timezone.utc)
sample_context = {
    "weather_cache": {"weather": {"current": {"time": now.isoformat(), "temperature_2m": 30, "relative_humidity_2m": 82}, "daily": {"time": [], "precipitation_sum": []}}},
    "weather_soil_history": [{"created_at": now.isoformat(), "soil_moisture": 42}],
    "watering_cycles": [{"started_at": now.isoformat(), "duration_seconds": 300, "source": "AUTO"}],
    "irrigation_events": [{"timestamp": now.isoformat(), "event": "PUMP_ON"}],
}
context = crop_module.ENGINE._field_context(sample_context)
check(context["weather"]["available"] and context["soil"]["samples"] == 1 and context["irrigation"]["cycles_last_7d"] == 1,
      "Weather, soil history and watering events are assembled as separate farm context")

check(not (ROOT / "data" / "farmvoice.sqlite3").exists(), "No local account database or test account is bundled")
crop_module.MOBILE_MODEL = _original_mobile_model
print("\nVALIDATION RESULT: PASS (static/source checks, migration simulation, model-adapter calibration smoke test and bundled reference fixtures). Live Hugging Face model inference, browser camera and hardware remain untested.")
