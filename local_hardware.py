"""Farm Voice local hardware agent with account sessions and optional ESP32 bridge.

Runs only on loopback, serves the Farm Voice frontend, enumerates Windows COM
ports using pySerial, and bridges serial/Bluetooth Classic SPP to the browser.
It is intentionally separate from the cloud Flask API and accepts commands only from the loopback dashboard.
"""
from __future__ import annotations

import json
import re
import base64
import threading
import time
import sqlite3
import secrets
import hashlib
import hmac
import uuid
import os
from http.cookies import SimpleCookie
from collections import deque
from contextlib import contextmanager
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs
from typing import Any

try:
    from crop_doctor_engine import ENGINE as CROP_DOCTOR_ENGINE
except Exception as crop_engine_import_error:  # Keep account and hardware pages available if optional image deps fail.
    CROP_DOCTOR_ENGINE = None  # type: ignore[assignment]
    CROP_ENGINE_IMPORT_ERROR = str(crop_engine_import_error)
else:
    CROP_ENGINE_IMPORT_ERROR = None

try:
    import serial
    from serial.tools import list_ports
    PYSERIAL_ERROR: str | None = None
except Exception as exc:  # Keep the UI available and explain the missing dependency.
    serial = None  # type: ignore[assignment]
    list_ports = None  # type: ignore[assignment]
    PYSERIAL_ERROR = str(exc)

ROOT = Path(__file__).resolve().parent
FRONTEND = ROOT / "frontend"
HOST = "127.0.0.1"
PORT = 8766
DEFAULT_BAUD = 115200
ALLOWED_BAUDS = {9600, 19200, 38400, 57600, 115200}
MAX_EVENTS = 500
MAX_COMMAND_LENGTH = 96
def _farmvoice_data_directory() -> Path:
    """Use a stable per-user data directory so accounts survive ZIP upgrades/re-extraction."""
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))
    return base / "FarmVoice"


DATA_DIR = _farmvoice_data_directory()
DATABASE_PATH = DATA_DIR / "farmvoice.sqlite3"
LEGACY_DATABASE_PATH = ROOT / "data" / "farmvoice.sqlite3"
_data_migration_lock = threading.Lock()
_data_migration_done = False
SESSION_COOKIE = "farmvoice_session"
SESSION_REMEMBER_SECONDS = 14 * 24 * 60 * 60
SESSION_TEMP_SECONDS = 12 * 60 * 60
PASSWORD_ITERATIONS = 310_000
ALLOWED_ROLES = {"Farm Owner", "Farm Manager", "Farm Authority", "Field Supervisor"}
_auth_attempt_lock = threading.Lock()
_auth_attempts: dict[str, tuple[int, float]] = {}

_lock = threading.RLock()
_serial: Any = None
_reader_thread: threading.Thread | None = None
_reader_stop = threading.Event()
_events: deque[dict[str, Any]] = deque(maxlen=MAX_EVENTS)
_next_seq = 1
_latest_telemetry: dict[str, Any] | None = None
_last_rx: str | None = None
_last_error: str | None = None
_connected_port: str | None = None
_connected_baud: int | None = None



def _ensure_persistent_data_directory() -> None:
    global _data_migration_done
    with _data_migration_lock:
        if _data_migration_done:
            return
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        # One-time safe migration from earlier releases that stored accounts
        # inside the extracted project folder. SQLite backup includes committed rows.
        if not DATABASE_PATH.exists() and LEGACY_DATABASE_PATH.is_file():
            source = sqlite3.connect(str(LEGACY_DATABASE_PATH), timeout=15)
            target = sqlite3.connect(str(DATABASE_PATH), timeout=15)
            try:
                source.backup(target)
                check = target.execute("PRAGMA integrity_check").fetchone()
                if not check or check[0] != "ok":
                    target.close()
                    DATABASE_PATH.unlink(missing_ok=True)
                    raise RuntimeError("The previous Farm Voice account database could not be verified during migration.")
            finally:
                source.close()
                target.close()
        _data_migration_done = True


def db_connect() -> sqlite3.Connection:
    _ensure_persistent_data_directory()
    conn = sqlite3.connect(DATABASE_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


@contextmanager
def db():
    conn = db_connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_database() -> None:
    with db() as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS accounts (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL UNIQUE,
                full_name TEXT NOT NULL,
                farm_name TEXT NOT NULL,
                email TEXT NOT NULL COLLATE NOCASE UNIQUE,
                role TEXT NOT NULL,
                region TEXT NOT NULL DEFAULT '',
                password_salt TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS sessions (
                token_hash TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                expires_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS sessions_account_idx ON sessions(account_id);
            CREATE TABLE IF NOT EXISTS account_data (
                account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
                payload_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
        """)


def _now_epoch() -> int:
    return int(time.time())


def _password_hash(password: str, salt_hex: str) -> str:
    salt = bytes.fromhex(salt_hex)
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PASSWORD_ITERATIONS, dklen=32).hex()


def _new_password_fields(password: str) -> tuple[str, str]:
    salt = secrets.token_bytes(16).hex()
    return salt, _password_hash(password, salt)


def _profile_from_row(row: sqlite3.Row) -> dict[str, str]:
    return {
        "id": row["id"], "user_id": row["user_id"], "name": row["full_name"],
        "farm_name": row["farm_name"], "email": row["email"],
        "role": row["role"], "region": row["region"] or "",
        "created_at": row["created_at"], "updated_at": row["updated_at"]
    }


def _cookie_token(handler: "Handler") -> str | None:
    cookie = SimpleCookie()
    try:
        cookie.load(handler.headers.get("Cookie", ""))
        morsel = cookie.get(SESSION_COOKIE)
        return morsel.value if morsel else None
    except Exception:
        return None


def _current_account(handler: "Handler") -> tuple[dict[str, str] | None, str | None]:
    token = _cookie_token(handler)
    if not token:
        return None, None
    token_hash = hashlib.sha256(token.encode("ascii", errors="ignore")).hexdigest()
    with db() as conn:
        row = conn.execute(
            """SELECT a.*, s.expires_at FROM sessions s
               JOIN accounts a ON a.id=s.account_id WHERE s.token_hash=?""",
            (token_hash,)
        ).fetchone()
        if not row:
            return None, token_hash
        if int(row["expires_at"]) <= _now_epoch():
            conn.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash,))
            return None, token_hash
        return _profile_from_row(row), token_hash


def _make_session(account_id: str, remember: bool) -> tuple[str, int]:
    token = secrets.token_urlsafe(40)
    ttl = SESSION_REMEMBER_SECONDS if remember else SESSION_TEMP_SECONDS
    expires = _now_epoch() + ttl
    token_hash = hashlib.sha256(token.encode("ascii")).hexdigest()
    with db() as conn:
        conn.execute(
            "INSERT INTO sessions(token_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
            (token_hash, account_id, utc_now(), expires)
        )
    return token, ttl if remember else 0


def _auth_rate_limited(key: str, success: bool = False) -> bool:
    now = time.monotonic()
    with _auth_attempt_lock:
        count, start = _auth_attempts.get(key, (0, now))
        if now - start > 600:
            count, start = 0, now
        if success:
            _auth_attempts.pop(key, None)
            return False
        count += 1
        _auth_attempts[key] = (count, start)
        return count > 8


def _normal_email(value: Any) -> str:
    return str(value or "").strip().lower()


def _validate_profile_fields(data: dict[str, Any], *, signup: bool) -> tuple[dict[str, str] | None, str | None]:
    full_name = str(data.get("full_name", data.get("name", ""))).strip()
    farm_name = str(data.get("farm_name", "")).strip()
    email = _normal_email(data.get("email"))
    role = str(data.get("role", "Farm Owner")).strip()
    region = str(data.get("region", "")).strip()
    if not 2 <= len(full_name) <= 80:
        return None, "Enter a name between 2 and 80 characters."
    if not 2 <= len(farm_name) <= 100:
        return None, "Enter a farm or organisation name between 2 and 100 characters."
    if len(email) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", email):
        return None, "Enter a valid email address."
    if role not in ALLOWED_ROLES:
        return None, "Choose a valid farm role."
    if len(region) > 120:
        return None, "Farm location must be 120 characters or fewer."
    return {"full_name": full_name, "farm_name": farm_name, "email": email, "role": role, "region": region}, None


def _user_id_exists(conn: sqlite3.Connection, candidate: str) -> bool:
    return conn.execute("SELECT 1 FROM accounts WHERE user_id=?", (candidate,)).fetchone() is not None


def _write_serial_line(command: str, *, log_line: str | None = None) -> bool:
    """Write one trusted internal command to the connected ESP32."""
    with _lock:
        current = _serial
    if current is None or not getattr(current, "is_open", False):
        return False
    try:
        current.write((command + "\n").encode("ascii"))
        current.flush()
        if log_line:
            add_event(log_line)
        return True
    except Exception as exc:
        global _last_error
        with _lock:
            _last_error = f"Device control write failed: {exc}"
        add_event(f"BRIDGE ERROR: {_last_error}")
        return False


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def add_event(line: str, payload: dict[str, Any] | None = None) -> None:
    global _next_seq, _latest_telemetry, _last_rx
    with _lock:
        event: dict[str, Any] = {"seq": _next_seq, "line": line[:2000], "time": utc_now()}
        _next_seq += 1
        if payload is not None:
            event["payload"] = payload
            if payload.get("type") == "telemetry":
                _latest_telemetry = payload
                _last_rx = event["time"]
        elif line:
            _last_rx = event["time"]
        _events.append(event)


def get_ports() -> list[dict[str, str]]:
    if list_ports is None:
        return []
    found: list[dict[str, str]] = []
    try:
        system_ports = list_ports.comports()
    except Exception as exc:
        raise RuntimeError(f"Windows serial-port enumeration failed: {exc}") from exc
    for item in system_ports:
        found.append({
            "device": str(item.device),
            "description": str(item.description or "Serial device"),
            "manufacturer": str(getattr(item, "manufacturer", "") or ""),
            "hwid": str(getattr(item, "hwid", "") or ""),
        })
    return sorted(found, key=lambda row: row["device"].casefold())


def connection_state() -> dict[str, Any]:
    with _lock:
        connected = bool(_serial is not None and getattr(_serial, "is_open", False))
        return {
            "ok": True,
            "pyserial_available": serial is not None,
            "pyserial_error": PYSERIAL_ERROR,
            "connected": connected,
            "port": _connected_port if connected else None,
            "baud": _connected_baud if connected else None,
            "last_rx": _last_rx,
            "last_error": _last_error,
            "telemetry": _latest_telemetry,
        }


def _serial_reader(instance: Any) -> None:
    global _serial, _reader_thread, _last_error, _connected_port, _connected_baud
    while not _reader_stop.is_set():
        try:
            raw = instance.readline()
            if not raw:
                continue
            line = raw.decode("utf-8", errors="replace").replace("\x00", "").strip()
            if not line:
                continue
            parsed: dict[str, Any] | None = None
            if line.startswith("{") and line.endswith("}"):
                try:
                    candidate = json.loads(line)
                    if isinstance(candidate, dict):
                        parsed = candidate
                except json.JSONDecodeError:
                    parsed = None
            add_event(line, parsed)
        except Exception as exc:
            with _lock:
                _last_error = f"Serial read failed: {exc}"
            add_event(f"BRIDGE ERROR: Serial read failed: {exc}")
            break
    try:
        if getattr(instance, "is_open", False):
            instance.close()
    except Exception:
        pass
    with _lock:
        if _serial is instance:
            _serial = None
            _connected_port = None
            _connected_baud = None
        _reader_thread = None
    add_event("CONNECTION CLOSED")


def disconnect_serial() -> None:
    global _serial, _reader_thread, _connected_port, _connected_baud
    _reader_stop.set()
    with _lock:
        current = _serial
        _serial = None
        _connected_port = None
        _connected_baud = None
    if current is not None:
        try:
            current.close()
        except Exception:
            pass
    thread = _reader_thread
    if thread and thread.is_alive() and thread is not threading.current_thread():
        thread.join(timeout=1.0)
    _reader_thread = None
    add_event("Disconnected by dashboard")


def connect_serial(device: str, baud: int) -> tuple[bool, str]:
    global _serial, _reader_thread, _connected_port, _connected_baud, _last_error, _latest_telemetry, _last_rx
    if serial is None:
        return False, f"pySerial is not installed: {PYSERIAL_ERROR or 'unknown import error'}. Run start_windows.bat again."
    if baud not in ALLOWED_BAUDS:
        return False, "Unsupported baud rate. Choose one of the listed baud rates."
    if not device or len(device) > 40 or not re.fullmatch(r"[A-Za-z0-9_./:-]+", device):
        return False, "Invalid serial port name. Select a port from the detected list."
    visible = {port["device"] for port in get_ports()}
    if device not in visible:
        return False, f"{device} is no longer present. Refresh the COM-port list and try again."

    disconnect_serial()
    try:
        candidate = serial.Serial(
            port=device,
            baudrate=baud,
            bytesize=serial.EIGHTBITS,
            parity=serial.PARITY_NONE,
            stopbits=serial.STOPBITS_ONE,
            timeout=0.25,
            write_timeout=1.5,
        )
    except Exception as exc:
        msg = str(exc)
        if "PermissionError" in type(exc).__name__ or "access is denied" in msg.casefold() or "permission" in msg.casefold():
            msg += " — close Arduino Serial Monitor, PuTTY or any other app using this COM port."
        with _lock:
            _last_error = f"Could not open {device}: {msg}"
        return False, _last_error

    with _lock:
        _serial = candidate
        _connected_port = device
        _connected_baud = baud
        _last_error = None
        _latest_telemetry = None
        _last_rx = None
    _reader_stop.clear()
    _reader_thread = threading.Thread(target=_serial_reader, args=(candidate,), daemon=True, name="FarmVoiceSerialReader")
    _reader_thread.start()
    add_event(f"Connected to {device} at {baud} baud")
    # Opening a USB serial port can reset the ESP32. Allow setup to finish,
    # then request status. There is no device-side or website password lock.
    time.sleep(1.8)
    try:
        candidate.write(b"STATUS\n")
        candidate.flush()
    except Exception as exc:
        with _lock:
            _last_error = f"Connected, but initial STATUS request failed: {exc}"
    return True, f"Connected to {device} at {baud} baud. Waiting for ESP32 sensor telemetry."


COMMANDS = {
    "HELP", "STATUS", "PING", "CAL DRY", "CAL WET", "CAL RESET",
    "PUMP ON", "PUMP OFF", "AUTO ON", "AUTO OFF", "MODE:AUTO", "MODE:MANUAL",
}


def validate_command(command: str) -> str | None:
    cmd = " ".join(str(command).strip().upper().split())
    if len(cmd) > MAX_COMMAND_LENGTH:
        return None
    if cmd in COMMANDS:
        return cmd
    patterns = (
        r"SET THRESHOLD (?:[1-7]?\d|80)",
        r"MOTORTOGGLE:[01]",
        r"SOILMOISTURETHRESHOLD:(?:100|[1-9]?\d)(?:<START>)?,(?:100|[1-9]?\d)(?:<STOP>)?",
        r"MOTORTOGGLE:[01],SOILMOISTURETHRESHOLD:(?:100|[1-9]?\d)(?:<START>)?,(?:100|[1-9]?\d)(?:<STOP>)?",
    )
    if any(re.fullmatch(pattern, cmd) for pattern in patterns):
        return cmd
    return None


class Handler(SimpleHTTPRequestHandler):
    server_version = "FarmVoiceLocal/3.0"

    def __init__(self, *args: Any, **kwargs: Any):
        super().__init__(*args, directory=str(FRONTEND), **kwargs)

    def log_message(self, fmt: str, *args: Any) -> None:
        # Avoid noisy local HTTP logs; diagnostics are shown through the dashboard.
        return

    def _local_request_allowed(self) -> bool:
        host = self.headers.get("Host", "")
        if host not in {f"{HOST}:{PORT}", f"localhost:{PORT}"}:
            self.send_error(403, "Farm Voice local hardware service only accepts loopback requests")
            return False
        origin = self.headers.get("Origin")
        if origin and origin not in {f"http://{HOST}:{PORT}", f"http://localhost:{PORT}"}:
            self.send_error(403, "Cross-origin local hardware requests are not allowed")
            return False
        return True

    def _json(self, status: int, data: dict[str, Any], extra_headers: dict[str, str] | None = None) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store, max-age=0")
        self.send_header("X-Content-Type-Options", "nosniff")
        for key, value in (extra_headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self, max_bytes: int = 4 * 1024 * 1024) -> dict[str, Any]:
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 0 or length > max_bytes:
                return {}
            data = json.loads(self.rfile.read(length) or b"{}")
            return data if isinstance(data, dict) else {}
        except (ValueError, json.JSONDecodeError):
            return {}

    def do_GET(self) -> None:
        if not self._local_request_allowed():
            return
        parsed = urlparse(self.path)
        if parsed.path == "/local-api/auth/session":
            profile, _ = _current_account(self)
            if not profile:
                self._json(401, {"ok": False, "error": "Sign in to continue."})
                return
            self._json(200, {"ok": True, "profile": profile})
            return
        if parsed.path == "/local-api/account/data":
            profile, _ = _current_account(self)
            if not profile:
                self._json(401, {"ok": False, "error": "Your session has expired. Sign in again."})
                return
            with db() as conn:
                row = conn.execute("SELECT payload_json, updated_at FROM account_data WHERE account_id=?", (profile["id"],)).fetchone()
            if row:
                try:
                    payload = json.loads(row["payload_json"])
                except json.JSONDecodeError:
                    payload = {}
                self._json(200, {"ok": True, "has_data": True, "data": payload, "updated_at": row["updated_at"]})
            else:
                self._json(200, {"ok": True, "has_data": False, "data": None})
            return
        if parsed.path == "/local-api/crop/references":
            if CROP_DOCTOR_ENGINE is None:
                self._json(503, {"ok": False, "state": "error", "ready": False, "message": f"Crop image support is unavailable: {CROP_ENGINE_IMPORT_ERROR or 'engine not loaded'}", "references": []})
                return
            CROP_DOCTOR_ENGINE.start_preload()
            self._json(200, {"ok": True, **CROP_DOCTOR_ENGINE.get_status()})
            return
        if parsed.path == "/local-api/crop/history":
            profile, _ = _current_account(self)
            if not profile:
                self._json(401, {"ok": False, "error": "Sign in to view this farm's crop assessments."})
                return
            with db() as conn:
                row = conn.execute("SELECT payload_json FROM account_data WHERE account_id=?", (profile["id"],)).fetchone()
            payload = {}
            if row:
                try: payload = json.loads(row["payload_json"])
                except json.JSONDecodeError: payload = {}
            history = payload.get("crop_diagnoses", []) if isinstance(payload, dict) else []
            self._json(200, {"ok": True, "diagnoses": history if isinstance(history, list) else []})
            return
        if parsed.path == "/local-api/health":
            state = connection_state()
            self._json(200, {"ok": True, "service": "Farm Voice Local Hardware Agent", **state})
            return
        if parsed.path == "/local-api/ports":
            if serial is None:
                self._json(503, {"ok": False, "error": f"pySerial is unavailable: {PYSERIAL_ERROR}", "ports": []})
                return
            try:
                ports = get_ports()
            except Exception as exc:
                self._json(503, {"ok": False, "error": str(exc), "ports": []})
                return
            self._json(200, {"ok": True, "ports": ports})
            return
        if parsed.path == "/local-api/state":
            query = parse_qs(parsed.query)
            try:
                after = max(0, int(query.get("after", ["0"])[0]))
            except ValueError:
                after = 0
            with _lock:
                events = [event for event in _events if int(event["seq"]) > after]
                state = connection_state()
                current_seq = _next_seq - 1
            self._json(200, {**state, "events": events, "cursor": current_seq})
            return
        if parsed.path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return
        if parsed.path == "/":
            self.path = "/index.html"
        super().do_GET()

    def do_PUT(self) -> None:
        # Account data updates use the same origin/session validation as POST.
        self.do_POST()

    def do_POST(self) -> None:
        if not self._local_request_allowed():
            return
        path = urlparse(self.path).path
        data = self._read_json()
        if path == "/local-api/auth/signup":
            fields, error = _validate_profile_fields(data, signup=True)
            password = str(data.get("password", ""))
            if error:
                self._json(400, {"ok": False, "error": error})
                return
            if len(password) < 8 or len(password) > 128:
                self._json(400, {"ok": False, "error": "Use a password between 8 and 128 characters."})
                return
            assert fields is not None
            salt, password_hash = _new_password_fields(password)
            account_id = uuid.uuid4().hex
            now = utc_now()
            with db() as conn:
                existing = conn.execute("SELECT 1 FROM accounts WHERE email=? COLLATE NOCASE", (fields["email"],)).fetchone()
                if existing:
                    self._json(409, {"ok": False, "error": "An account with this email already exists. Sign in instead."})
                    return
                account_count = int(conn.execute("SELECT COUNT(*) FROM accounts").fetchone()[0])
                user_id = "FV-" + secrets.token_hex(4).upper()
                while _user_id_exists(conn, user_id):
                    user_id = "FV-" + secrets.token_hex(4).upper()
                conn.execute(
                    """INSERT INTO accounts(id,user_id,full_name,farm_name,email,role,region,password_salt,password_hash,created_at,updated_at)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                    (account_id, user_id, fields["full_name"], fields["farm_name"], fields["email"], fields["role"], fields["region"], salt, password_hash, now, now)
                )
                profile_row = conn.execute("SELECT * FROM accounts WHERE id=?", (account_id,)).fetchone()
            token, max_age = _make_session(account_id, bool(data.get("remember", True)))
            cookie = f"{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict" + (f"; Max-Age={max_age}" if max_age else "")
            self._json(201, {"ok": True, "profile": _profile_from_row(profile_row), "first_account": account_count == 0}, {"Set-Cookie": cookie})
            return
        if path == "/local-api/auth/login":
            identifier = str(data.get("identifier", data.get("email", ""))).strip()
            password = str(data.get("password", ""))
            rate_key = identifier.casefold()[:280]
            if _auth_rate_limited(rate_key):
                self._json(429, {"ok": False, "error": "Too many sign-in attempts. Wait 10 minutes and try again."})
                return
            with db() as conn:
                row = conn.execute(
                    "SELECT * FROM accounts WHERE email=? COLLATE NOCASE OR user_id=? COLLATE NOCASE",
                    (identifier, identifier)
                ).fetchone()
            valid = False
            if row and len(password) <= 128:
                candidate = _password_hash(password, row["password_salt"])
                valid = hmac.compare_digest(candidate, row["password_hash"])
            if not valid:
                self._json(401, {"ok": False, "error": "The user ID/email or password is incorrect."})
                return
            _auth_rate_limited(rate_key, success=True)
            token, max_age = _make_session(row["id"], bool(data.get("remember", True)))
            cookie = f"{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Strict" + (f"; Max-Age={max_age}" if max_age else "")
            self._json(200, {"ok": True, "profile": _profile_from_row(row)}, {"Set-Cookie": cookie})
            return
        if path == "/local-api/auth/logout":
            _, token_hash = _current_account(self)
            if token_hash:
                with db() as conn:
                    conn.execute("DELETE FROM sessions WHERE token_hash=?", (token_hash,))
            self._json(200, {"ok": True}, {"Set-Cookie": f"{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"})
            return
        if path == "/local-api/auth/profile":
            profile, _ = _current_account(self)
            if not profile:
                self._json(401, {"ok": False, "error": "Your session has expired. Sign in again."})
                return
            fields, error = _validate_profile_fields(data, signup=False)
            if error:
                self._json(400, {"ok": False, "error": error})
                return
            assert fields is not None
            with db() as conn:
                collision = conn.execute("SELECT id FROM accounts WHERE email=? COLLATE NOCASE AND id<>?", (fields["email"], profile["id"])).fetchone()
                if collision:
                    self._json(409, {"ok": False, "error": "That email is already linked to another account."})
                    return
                conn.execute(
                    "UPDATE accounts SET full_name=?,farm_name=?,email=?,role=?,region=?,updated_at=? WHERE id=?",
                    (fields["full_name"], fields["farm_name"], fields["email"], fields["role"], fields["region"], utc_now(), profile["id"])
                )
                row = conn.execute("SELECT * FROM accounts WHERE id=?", (profile["id"],)).fetchone()
            self._json(200, {"ok": True, "profile": _profile_from_row(row)})
            return
        if path == "/local-api/auth/password":
            profile, _ = _current_account(self)
            if not profile:
                self._json(401, {"ok": False, "error": "Your session has expired. Sign in again."})
                return
            current_password = str(data.get("current_password", ""))
            new_password = str(data.get("new_password", ""))
            with db() as conn:
                row = conn.execute("SELECT password_salt,password_hash FROM accounts WHERE id=?", (profile["id"],)).fetchone()
                if not row or not hmac.compare_digest(_password_hash(current_password, row["password_salt"]), row["password_hash"]):
                    self._json(401, {"ok": False, "error": "Current password is incorrect."})
                    return
                if len(new_password) < 8 or len(new_password) > 128:
                    self._json(400, {"ok": False, "error": "Use a new password between 8 and 128 characters."})
                    return
                salt, password_hash = _new_password_fields(new_password)
                conn.execute("UPDATE accounts SET password_salt=?,password_hash=?,updated_at=? WHERE id=?", (salt, password_hash, utc_now(), profile["id"]))
            self._json(200, {"ok": True, "message": "Password updated successfully."})
            return
        if path == "/local-api/crop/diagnose":
            profile, _ = _current_account(self)
            if not profile:
                self._json(401, {"ok": False, "error": "Sign in before submitting a crop assessment."})
                return
            if CROP_DOCTOR_ENGINE is None:
                self._json(503, {"ok": False, "error": f"Crop image support is unavailable: {CROP_ENGINE_IMPORT_ERROR or 'engine not loaded'}"})
                return
            encoded = str(data.get("image_base64", ""))
            if len(encoded) > 1_800_000:
                self._json(413, {"ok": False, "error": "The resized leaf image is too large. Choose a smaller image."})
                return
            if encoded.startswith("data:"):
                encoded = encoded.split(",", 1)[-1]
            try:
                image_bytes = base64.b64decode(encoded, validate=True)
            except Exception:
                self._json(400, {"ok": False, "error": "The submitted image data is not valid."})
                return
            if not image_bytes or len(image_bytes) > 1_250_000:
                self._json(413, {"ok": False, "error": "The resized leaf image must be less than 1.25 MB."})
                return
            crop_type = str(data.get("crop_type", "")).strip()[:40]
            symptoms = data.get("symptoms", [])
            if not isinstance(symptoms, list): symptoms = []
            notes = str(data.get("notes", ""))[:800]
            with db() as conn:
                row = conn.execute("SELECT payload_json FROM account_data WHERE account_id=?", (profile["id"],)).fetchone()
            account_payload: dict[str, Any] = {}
            if row:
                try:
                    decoded_payload = json.loads(row["payload_json"])
                    account_payload = decoded_payload if isinstance(decoded_payload, dict) else {}
                except json.JSONDecodeError:
                    account_payload = {}
            try:
                diagnosis = CROP_DOCTOR_ENGINE.diagnose(image_bytes, crop_type, [str(x) for x in symptoms[:20]], notes, account_payload)
            except ValueError as exc:
                self._json(400, {"ok": False, "error": str(exc)})
                return
            except RuntimeError as exc:
                self._json(503, {"ok": False, "error": str(exc)})
                return
            if not diagnosis.get("supported", True):
                self._json(422, {"ok": False, **diagnosis})
                return
            history = account_payload.get("crop_diagnoses", [])
            if not isinstance(history, list): history = []
            # Retain compact, account-scoped reports and thumbnails, not original full-resolution uploads.
            history.insert(0, diagnosis)
            history = history[:40]
            account_payload["crop_diagnoses"] = history
            serialized = json.dumps(account_payload, ensure_ascii=False, separators=(",", ":"))
            if len(serialized.encode("utf-8")) > 1_500_000:
                history = history[:20]
                account_payload["crop_diagnoses"] = history
                serialized = json.dumps(account_payload, ensure_ascii=False, separators=(",", ":"))
            stamp = utc_now()
            with db() as conn:
                conn.execute(
                    """INSERT INTO account_data(account_id,payload_json,updated_at) VALUES(?,?,?)
                       ON CONFLICT(account_id) DO UPDATE SET payload_json=excluded.payload_json, updated_at=excluded.updated_at""",
                    (profile["id"], serialized, stamp)
                )
            self._json(200, {"ok": True, "diagnosis": diagnosis, "history_count": len(history), "saved_at": stamp})
            return
        if path == "/local-api/account/data":
            profile, _ = _current_account(self)
            if not profile:
                self._json(401, {"ok": False, "error": "Your session has expired. Sign in again."})
                return
            payload = data.get("data")
            if not isinstance(payload, dict):
                self._json(400, {"ok": False, "error": "Account data must be an object."})
                return
            allowed = {"crop_records", "irrigation_events", "watering_cycles", "pump_tracker", "weather_location", "weather_cache", "weather_soil_history", "crop_diagnoses"}
            clean = {key: payload[key] for key in allowed if key in payload}
            serialized = json.dumps(clean, ensure_ascii=False, separators=(",", ":"))
            if len(serialized.encode("utf-8")) > 1_500_000:
                self._json(413, {"ok": False, "error": "Farm records exceed the account storage limit."})
                return
            stamp = utc_now()
            with db() as conn:
                conn.execute(
                    """INSERT INTO account_data(account_id,payload_json,updated_at) VALUES(?,?,?)
                       ON CONFLICT(account_id) DO UPDATE SET payload_json=excluded.payload_json, updated_at=excluded.updated_at""",
                    (profile["id"], serialized, stamp)
                )
            self._json(200, {"ok": True, "updated_at": stamp})
            return
        if path == "/local-api/connect":
            device = str(data.get("port", "")).strip()
            try:
                baud = int(data.get("baud", DEFAULT_BAUD))
            except (TypeError, ValueError):
                self._json(400, {"ok": False, "error": "Invalid baud rate."})
                return
            ok, message = connect_serial(device, baud)
            self._json(200 if ok else 400, {"ok": ok, "message": message, **connection_state()})
            return
        if path == "/local-api/disconnect":
            disconnect_serial()
            self._json(200, {"ok": True, "message": "Serial device disconnected.", **connection_state()})
            return
        if path == "/local-api/command":
            cmd = validate_command(str(data.get("command", "")))
            if cmd is None:
                self._json(400, {"ok": False, "error": "Unsupported command. Use a dashboard shortcut or firmware HELP."})
                return
            with _lock:
                current = _serial
            if current is None or not getattr(current, "is_open", False):
                self._json(409, {"ok": False, "error": "No ESP32 COM port is connected."})
                return
            try:
                current.write((cmd + "\n").encode("ascii"))
                current.flush()
                add_event(f"> {cmd}")
                self._json(200, {"ok": True, "message": f"Command sent: {cmd}", "command": cmd})
            except Exception as exc:
                with _lock:
                    global _last_error
                    _last_error = f"Command write failed: {exc}"
                self._json(500, {"ok": False, "error": _last_error})
            return
        self._json(404, {"ok": False, "error": "Unknown local hardware endpoint."})


def main() -> None:
    if not FRONTEND.is_dir():
        raise SystemExit(f"Frontend folder not found: {FRONTEND}")
    init_database()
    if CROP_DOCTOR_ENGINE is not None:
        CROP_DOCTOR_ENGINE.start_preload()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    print("\nFARM VOICE — LOCAL HARDWARE MODE")
    print(f"Dashboard : http://{HOST}:{PORT}")
    print("COM ports : USB serial + Windows Bluetooth Classic SPP (via pySerial)")
    print(f"Accounts  : Persistent local database at {DATABASE_PATH} (salted password hashes; no plaintext passwords)")
    print("Control   : Farm Voice website controls; ESP32 irrigation runs independently")
    if serial is None:
        print(f"WARNING   : pySerial unavailable: {PYSERIAL_ERROR}")
        print("Run start_windows.bat to install the local hardware dependency.")
    print("Keep this terminal open while using hardware control. Press Ctrl+C to stop.\n")
    try:
        import webbrowser
        threading.Timer(1.0, lambda: webbrowser.open(f"http://{HOST}:{PORT}")).start()
    except Exception:
        pass
    try:
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        print("\nShutting down Farm Voice local hardware mode...")
    finally:
        disconnect_serial()
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
