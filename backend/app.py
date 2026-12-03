"""Farm Voice API starter.

This API stores ESP32 telemetry and queues pump/settings commands. The ESP32
must enforce physical pump safety locally; a web server is not a safety device.
"""
from __future__ import annotations

import json
import os
import secrets
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from flask import Flask, jsonify, request
from flask_cors import CORS
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

APP_DIR = Path(__file__).resolve().parent
DB_PATH = Path(os.getenv("DATABASE_PATH", str(APP_DIR / "farmvoice.sqlite3")))
SECRET_KEY = os.getenv("SECRET_KEY", "development-only-change-this-secret")
DEVICE_API_KEY = os.getenv("DEVICE_API_KEY", "")
CONTROL_PASSWORD = os.getenv("CONTROL_PASSWORD", "")
CORS_ORIGINS = os.getenv("CORS_ORIGINS", "*")
TOKEN_MAX_AGE = int(os.getenv("CONTROL_TOKEN_MAX_AGE", "28800"))

app = Flask(__name__)
app.config["JSON_SORT_KEYS"] = False
CORS(app, resources={r"/api/*": {"origins": CORS_ORIGINS.split(",") if CORS_ORIGINS != "*" else "*"}})
serializer = URLSafeTimedSerializer(SECRET_KEY, salt="farmvoice-control")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with db() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS telemetry (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              created_at TEXT NOT NULL,
              soil_raw INTEGER,
              soil_moisture REAL,
              temperature REAL,
              humidity REAL,
              soil_ok INTEGER NOT NULL DEFAULT 0,
              dht_ok INTEGER NOT NULL DEFAULT 0,
              pump_state INTEGER NOT NULL DEFAULT 0,
              payload TEXT
            );
            CREATE TABLE IF NOT EXISTS settings (
              id INTEGER PRIMARY KEY CHECK (id = 1),
              auto_enabled INTEGER NOT NULL DEFAULT 0,
              threshold REAL NOT NULL DEFAULT 35,
              max_pump_seconds INTEGER NOT NULL DEFAULT 8,
              cooldown_seconds INTEGER NOT NULL DEFAULT 60,
              updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS pump_commands (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              created_at TEXT NOT NULL,
              state INTEGER NOT NULL,
              mode TEXT NOT NULL,
              status TEXT NOT NULL DEFAULT 'queued'
            );
            """
        )
        # Backward-compatible migration for databases created by earlier Farm Voice releases.
        columns = {row['name'] for row in conn.execute('PRAGMA table_info(settings)').fetchall()}
        if 'cooldown_seconds' not in columns:
            conn.execute('ALTER TABLE settings ADD COLUMN cooldown_seconds INTEGER NOT NULL DEFAULT 60')
        conn.execute(
            "INSERT OR IGNORE INTO settings (id, auto_enabled, threshold, max_pump_seconds, cooldown_seconds, updated_at) VALUES (1, 0, 35, 8, 60, CURRENT_TIMESTAMP)"
        )


def json_error(message: str, code: int):
    return jsonify({"ok": False, "error": message}), code


def require_device():
    supplied = request.headers.get("X-Device-Key", "")
    if not DEVICE_API_KEY:
        return json_error("DEVICE_API_KEY is not configured on the server.", 503)
    if not secrets.compare_digest(supplied, DEVICE_API_KEY):
        return json_error("Invalid device credentials.", 401)
    return None


def require_control():
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        return json_error("Farm control authorization is required.", 401)
    token = header[7:].strip()
    try:
        payload = serializer.loads(token, max_age=TOKEN_MAX_AGE)
        if payload.get("role") != "farm-control":
            return json_error("Invalid control token.", 401)
    except SignatureExpired:
        return json_error("Control session expired. Authorize again.", 401)
    except BadSignature:
        return json_error("Invalid control token.", 401)
    return None


@app.get("/api/health")
def health():
    return jsonify({"ok": True, "service": "Farm Voice API", "time": now_iso()})


@app.get("/api/status")
def status():
    with db() as conn:
        row = conn.execute("SELECT * FROM telemetry ORDER BY id DESC LIMIT 1").fetchone()
        settings = conn.execute("SELECT * FROM settings WHERE id=1").fetchone()
        queued = conn.execute("SELECT COUNT(*) AS n FROM pump_commands WHERE status='queued'").fetchone()["n"]
    telemetry = None
    if row:
        telemetry = {
            "timestamp": row["created_at"], "soil_raw": row["soil_raw"],
            "soil_moisture": row["soil_moisture"], "temperature": row["temperature"],
            "humidity": row["humidity"], "soil_ok": bool(row["soil_ok"]),
            "dht_ok": bool(row["dht_ok"]), "pump_state": bool(row["pump_state"])
        }
    return jsonify({"ok": True, "telemetry": telemetry, "settings": dict(settings) if settings else None, "queued_commands": queued})


@app.post("/api/telemetry")
def ingest_telemetry():
    auth_error = require_device()
    if auth_error:
        return auth_error
    payload = request.get_json(silent=True) or {}
    try:
        soil_raw = int(payload["soil_raw"]) if payload.get("soil_raw") is not None else None
        soil = float(payload["soil_moisture"] if "soil_moisture" in payload else payload["soil"]) if (payload.get("soil_moisture") is not None or payload.get("soil") is not None) else None
        temp = float(payload["temperature"]) if payload.get("temperature") is not None else None
        humidity = float(payload["humidity"]) if payload.get("humidity") is not None else None
        if soil is not None and not 0 <= soil <= 100:
            raise ValueError("soil moisture must be between 0 and 100")
        if temp is not None and not -40 <= temp <= 80:
            raise ValueError("temperature is outside the DHT22 range")
        if humidity is not None and not 0 <= humidity <= 100:
            raise ValueError("humidity must be between 0 and 100")
    except (KeyError, TypeError, ValueError) as exc:
        return json_error(f"Invalid telemetry payload: {exc}", 400)

    soil_ok = bool(payload.get("soil_ok", soil is not None))
    dht_ok = bool(payload.get("dht_ok", temp is not None and humidity is not None))
    pump_state = bool(payload.get("pump_state", False))
    stamp = now_iso()
    with db() as conn:
        conn.execute(
            """INSERT INTO telemetry (created_at, soil_raw, soil_moisture, temperature,
                 humidity, soil_ok, dht_ok, pump_state, payload)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (stamp, soil_raw, soil, temp, humidity, int(soil_ok), int(dht_ok), int(pump_state), json.dumps(payload))
        )
        conn.execute("DELETE FROM telemetry WHERE id NOT IN (SELECT id FROM telemetry ORDER BY id DESC LIMIT 2000)")
    return jsonify({"ok": True, "received_at": stamp})


@app.get("/api/history")
def history():
    try:
        limit = max(1, min(500, int(request.args.get("limit", "100"))))
    except ValueError:
        limit = 100
    with db() as conn:
        rows = conn.execute("SELECT * FROM telemetry ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    return jsonify({"ok": True, "items": [dict(row) for row in rows]})


@app.post("/api/auth/login")
def control_login():
    if not CONTROL_PASSWORD:
        return json_error("CONTROL_PASSWORD has not been configured on the backend.", 503)
    payload = request.get_json(silent=True) or {}
    password = str(payload.get("password", ""))
    if not secrets.compare_digest(password, CONTROL_PASSWORD):
        return json_error("Incorrect farm control password.", 401)
    token = serializer.dumps({"role": "farm-control", "issued": now_iso()})
    return jsonify({"ok": True, "token": token, "expires_in": TOKEN_MAX_AGE})


@app.post("/api/pump")
def pump_command():
    auth_error = require_control()
    if auth_error:
        return auth_error
    payload = request.get_json(silent=True) or {}
    if not isinstance(payload.get("state"), bool):
        return json_error("state must be true or false", 400)
    mode = str(payload.get("mode", "manual")).lower()
    if mode != "manual":
        return json_error("Only manual commands are accepted from this endpoint.", 400)
    stamp = now_iso()
    with db() as conn:
        cur = conn.execute("INSERT INTO pump_commands (created_at, state, mode, status) VALUES (?, ?, ?, 'queued')", (stamp, int(payload["state"]), mode))
    return jsonify({"ok": True, "command_id": cur.lastrowid, "status": "queued", "created_at": stamp})


@app.post("/api/settings")
def save_settings():
    auth_error = require_control()
    if auth_error:
        return auth_error
    payload = request.get_json(silent=True) or {}
    try:
        auto_enabled = bool(payload.get("auto_enabled", False))
        threshold = float(payload.get("threshold", 35))
        max_seconds = int(payload.get("max_pump_seconds", 8))
        cooldown_seconds = int(payload.get("cooldown_seconds", 60))
        if not 5 <= threshold <= 80:
            raise ValueError("threshold must be between 5 and 80 percent")
        if not 1 <= max_seconds <= 30:
            raise ValueError("max_pump_seconds must be between 1 and 30")
        if not 10 <= cooldown_seconds <= 600:
            raise ValueError("cooldown_seconds must be between 10 and 600")
    except (TypeError, ValueError) as exc:
        return json_error(str(exc), 400)
    # Safety: the server stores settings only. The ESP32 must enforce all pump rules locally.
    stamp = now_iso()
    with db() as conn:
        conn.execute("UPDATE settings SET auto_enabled=?, threshold=?, max_pump_seconds=?, cooldown_seconds=?, updated_at=? WHERE id=1", (int(auto_enabled), threshold, max_seconds, cooldown_seconds, stamp))
    return jsonify({"ok": True, "settings": {"auto_enabled": auto_enabled, "threshold": threshold, "max_pump_seconds": max_seconds, "cooldown_seconds": cooldown_seconds, "updated_at": stamp}})


@app.get("/api/device/command")
def device_command():
    auth_error = require_device()
    if auth_error:
        return auth_error
    with db() as conn:
        command = conn.execute("SELECT * FROM pump_commands WHERE status='queued' ORDER BY id ASC LIMIT 1").fetchone()
        settings = conn.execute("SELECT * FROM settings WHERE id=1").fetchone()
        if command:
            conn.execute("UPDATE pump_commands SET status='delivered' WHERE id=?", (command["id"],))
    return jsonify({
        "ok": True,
        "command": ({"id": command["id"], "pump_state": bool(command["state"]), "mode": command["mode"]} if command else None),
        "settings": {"auto_enabled": bool(settings["auto_enabled"]), "threshold": settings["threshold"], "max_pump_seconds": settings["max_pump_seconds"], "cooldown_seconds": settings["cooldown_seconds"]} if settings else None
    })


@app.post("/api/device/ack")
def device_ack():
    auth_error = require_device()
    if auth_error:
        return auth_error
    payload = request.get_json(silent=True) or {}
    try:
        command_id = int(payload["command_id"])
        applied = bool(payload["applied"])
    except (KeyError, TypeError, ValueError):
        return json_error("command_id and applied are required", 400)
    with db() as conn:
        conn.execute("UPDATE pump_commands SET status=? WHERE id=?", ("applied" if applied else "rejected", command_id))
    return jsonify({"ok": True})


@app.get("/api/pump/history")
def pump_history():
    auth_error = require_control()
    if auth_error:
        return auth_error
    try:
        limit = max(1, min(100, int(request.args.get("limit", "25"))))
    except ValueError:
        limit = 25
    with db() as conn:
        rows = conn.execute(
            "SELECT id, created_at, state, mode, status FROM pump_commands ORDER BY id DESC LIMIT ?",
            (limit,)
        ).fetchall()
    return jsonify({"ok": True, "items": [dict(row) for row in rows]})


@app.post("/api/assistant")
def assistant():
    # Gemini integration is intentionally not faked. Add the API call server-side before enabling.
    if not os.getenv("GEMINI_API_KEY"):
        return json_error("Gemini is not configured yet. Add GEMINI_API_KEY to the backend environment.", 503)
    return json_error("Gemini adapter is a separate integration milestone; no diagnosis or AI output was generated.", 501)


@app.post("/api/disease/predict")
def disease_predict():
    return json_error("MobileNetV2 model is not deployed. No disease prediction was made.", 501)


@app.errorhandler(404)
def not_found(_error):
    if request.path.startswith("/api/"):
        return json_error("API endpoint not found", 404)
    return jsonify({"error": "Not found"}), 404


init_db()

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", "5000")), debug=False)
