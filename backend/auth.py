"""
User management, encryption, and session handling for VauKash Multi-User.
"""

import os
import sqlite3
import hashlib
import hmac
import secrets
import threading
import time
from datetime import datetime
from typing import Optional, Dict, Any, Tuple
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
from cryptography.hazmat.primitives import hashes
from .logger import logger

DATA_DIR = os.environ.get("DATA_DIR", os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data"))
USERS_DB_PATH = os.path.join(DATA_DIR, "users.db")
USERS_STORE_DIR = os.path.join(DATA_DIR, "users")

# Lock for user DB operations
_auth_lock = threading.Lock()

# In-memory session store: session_token -> {user_id, username, role, key, expires_at, last_active}
_sessions: Dict[str, Dict[str, Any]] = {}
SESSION_TTL_SECONDS = 3600 * 24 * 7  # 7 days

# In-memory open connections per user: user_id -> LockedConnection
_user_connections: Dict[str, Any] = {}
_conn_lock = threading.Lock()


class _ThreadSafeCursor:
    """Thread-safe proxy for sqlite3.Cursor."""
    def __init__(self, cur: sqlite3.Cursor, lock: threading.RLock):
        self._cur = cur
        self._lock = lock

    def execute(self, sql: str, params: Any = ()):
        with self._lock:
            self._cur.execute(sql, params)
            return self

    def executemany(self, sql: str, seq_of_params: Any):
        with self._lock:
            self._cur.executemany(sql, seq_of_params)
            return self

    def executescript(self, sql_script: str):
        with self._lock:
            self._cur.executescript(sql_script)
            return self

    def fetchone(self):
        with self._lock:
            return self._cur.fetchone()

    def fetchall(self):
        with self._lock:
            return self._cur.fetchall()

    def fetchmany(self, size: Optional[int] = None):
        with self._lock:
            return self._cur.fetchmany(size) if size is not None else self._cur.fetchmany()

    @property
    def lastrowid(self):
        with self._lock:
            return self._cur.lastrowid

    @property
    def rowcount(self):
        with self._lock:
            return self._cur.rowcount

    @property
    def description(self):
        with self._lock:
            return self._cur.description

    def close(self):
        with self._lock:
            return self._cur.close()

    def __iter__(self):
        with self._lock:
            rows = self._cur.fetchall()
        return iter(rows)

    def __getattr__(self, name: str):
        return getattr(self._cur, name)


class ThreadSafeUserConnection:
    """
    Thread-safe wrapper around an in-memory SQLite connection.
    Protects multi-threaded operations in ThreadingHTTPServer.
    """
    def __init__(self, conn: sqlite3.Connection):
        self._conn = conn
        self._lock = threading.RLock()

    def cursor(self) -> _ThreadSafeCursor:
        with self._lock:
            return _ThreadSafeCursor(self._conn.cursor(), self._lock)

    def execute(self, sql: str, params: Any = ()):
        with self._lock:
            return _ThreadSafeCursor(self._conn.execute(sql, params), self._lock)

    def executemany(self, sql: str, seq_of_params: Any):
        with self._lock:
            return _ThreadSafeCursor(self._conn.executemany(sql, seq_of_params), self._lock)

    def executescript(self, sql_script: str):
        with self._lock:
            return _ThreadSafeCursor(self._conn.executescript(sql_script), self._lock)

    def commit(self):
        with self._lock:
            return self._conn.commit()

    def rollback(self):
        with self._lock:
            return self._conn.rollback()

    def serialize(self) -> bytes:
        with self._lock:
            return self._conn.serialize()

    def deserialize(self, data: bytes):
        with self._lock:
            # When an SQLite database was previously configured with journal_mode = WAL,
            # bytes 18 and 19 in the file header are set to 0x02.
            # In SQLite, in-memory databases (:memory:) cannot operate in WAL mode.
            # Attempting to query or set cache_size on a deserialized WAL image in memory
            # triggers sqlite3.OperationalError: unable to open database file.
            # Overwriting bytes 18 and 19 with 0x01 resets the version to rollback journal.
            if len(data) >= 100 and data.startswith(b"SQLite format 3\x00"):
                if data[18] != 1 or data[19] != 1:
                    ba = bytearray(data)
                    ba[18] = 1
                    ba[19] = 1
                    data = bytes(ba)
            return self._conn.deserialize(data)

    def close(self):
        with self._lock:
            return self._conn.close()

    def __enter__(self):
        self._lock.acquire()
        self._conn.__enter__()
        return self

    def __exit__(self, exc_type, exc_val, exc_tb):
        try:
            self._conn.__exit__(exc_type, exc_val, exc_tb)
        finally:
            self._lock.release()

    def __getattr__(self, name: str):
        return getattr(self._conn, name)


def get_users_db() -> sqlite3.Connection:
    os.makedirs(DATA_DIR, exist_ok=True)
    os.makedirs(USERS_STORE_DIR, exist_ok=True)
    conn = sqlite3.connect(USERS_DB_PATH, timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_users_db():
    with _auth_lock:
        conn = get_users_db()
        with conn:
            conn.execute("""
            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                username TEXT NOT NULL UNIQUE,
                email TEXT,
                password_hash TEXT NOT NULL,
                password_salt TEXT NOT NULL,
                encryption_salt TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'user', -- 'admin' or 'user'
                is_active INTEGER NOT NULL DEFAULT 1,
                force_password_change INTEGER NOT NULL DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                last_login_at TIMESTAMP,
                failed_login_attempts INTEGER DEFAULT 0
            )
            """)
        conn.close()


def hash_password(password: str, salt: bytes) -> str:
    """Hashes password with PBKDF2-HMAC-SHA256."""
    dk = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, 100_000)
    return dk.hex()


def derive_encryption_key(password: str, salt: bytes) -> bytes:
    """Derives a 256-bit AES-GCM encryption key from password and encryption salt."""
    kdf = PBKDF2HMAC(
        algorithm=hashes.SHA256(),
        length=32,
        salt=salt,
        iterations=100_000
    )
    return kdf.derive(password.encode('utf-8'))


def get_user_enc_file_path(user_id: str) -> str:
    return os.path.join(USERS_STORE_DIR, f"{user_id}.db.enc")


def encrypt_bytes(raw: bytes, key: bytes) -> bytes:
    aes = AESGCM(key)
    nonce = os.urandom(12)
    return nonce + aes.encrypt(nonce, raw, None)


def decrypt_bytes(ciphertext: bytes, key: bytes) -> bytes:
    aes = AESGCM(key)
    nonce = ciphertext[:12]
    body = ciphertext[12:]
    return aes.decrypt(nonce, body, None)


def create_session(user_row: sqlite3.Row, encryption_key: bytes) -> str:
    token = secrets.token_urlsafe(32)
    with _auth_lock:
        _sessions[token] = {
            "id": user_row["id"],
            "user_id": user_row["id"],
            "username": user_row["username"],
            "role": user_row["role"],
            "key": encryption_key,
            "expires_at": time.time() + SESSION_TTL_SECONDS,
            "last_active": time.time()
        }
    return token


def validate_session(token: Optional[str]) -> Optional[Dict[str, Any]]:
    if not token:
        return None
    with _auth_lock:
        sess = _sessions.get(token)
        if not sess:
            return None
        if time.time() > sess["expires_at"]:
            del _sessions[token]
            return None
        sess["last_active"] = time.time()
        return dict(sess)


def destroy_session(token: Optional[str]):
    if not token:
        return
    with _auth_lock:
        sess = _sessions.pop(token, None)
        if sess:
            user_id = sess["user_id"]
            # Check if user has other active sessions; if not, persist and close connection
            active_for_user = any(s["user_id"] == user_id for s in _sessions.values())
            if not active_for_user:
                persist_and_close_user_db(user_id, sess["key"])


def get_user_db_connection(user_id: str, encryption_key: bytes) -> sqlite3.Connection:
    """
    Returns an open SQLite connection (:memory:) for the user.
    If not already open, decrypts the user's database into memory.
    """
    with _conn_lock:
        if user_id in _user_connections:
            return _user_connections[user_id]

        from .database import init_db_connection

        enc_path = get_user_enc_file_path(user_id)
        mem = sqlite3.connect(':memory:', check_same_thread=False)
        mem.row_factory = sqlite3.Row
        mem.execute("PRAGMA foreign_keys = ON")

        if os.path.exists(enc_path) and os.path.getsize(enc_path) > 12:
            with open(enc_path, "rb") as f:
                cipher = f.read()
            raw_db = decrypt_bytes(cipher, encryption_key)
            # When an SQLite database was previously configured with journal_mode = WAL,
            # bytes 18 and 19 in the file header are set to 0x02.
            # In SQLite, in-memory databases (:memory:) cannot operate in WAL mode.
            # Attempting to query or set cache_size on a deserialized WAL image in memory
            # triggers sqlite3.OperationalError: unable to open database file.
            # Overwriting bytes 18 and 19 with 0x01 resets the version to rollback journal.
            if len(raw_db) >= 100 and raw_db.startswith(b"SQLite format 3\x00"):
                if raw_db[18] != 1 or raw_db[19] != 1:
                    ba = bytearray(raw_db)
                    ba[18] = 1
                    ba[19] = 1
                    raw_db = bytes(ba)
            mem.deserialize(raw_db)
            # Run migrations / ensure schema is up-to-date on existing user databases
            init_db_connection(mem)
        else:
            # Initialize empty schema with defaults
            init_db_connection(mem)
            # Immediately persist encrypted
            raw_bytes = mem.serialize()
            encrypted = encrypt_bytes(raw_bytes, encryption_key)
            with open(enc_path, "wb") as f:
                f.write(encrypted)

        # Ensure temp tables, sorting, and indices stay in RAM without attempting disk file creation
        try:
            mem.execute("PRAGMA temp_store = MEMORY")
            mem.execute("PRAGMA cache_size = -64000")
            mem.execute("PRAGMA busy_timeout = 10000")
        except Exception as pe:
            logger.warning("Warnung beim Setzen der SQLite-Pragmas: %s", pe)

        safe_conn = ThreadSafeUserConnection(mem)
        _user_connections[user_id] = safe_conn
        return safe_conn


def persist_user_db(user_id: str, encryption_key: bytes):
    """Serializes the user's in-memory SQLite database, encrypts it, and writes to disk."""
    with _conn_lock:
        conn = _user_connections.get(user_id)
        if not conn:
            return
        raw_bytes = conn.serialize()
        encrypted = encrypt_bytes(raw_bytes, encryption_key)
        enc_path = get_user_enc_file_path(user_id)
        tmp_path = enc_path + ".tmp"
        with open(tmp_path, "wb") as f:
            f.write(encrypted)
        os.replace(tmp_path, enc_path)


def persist_and_close_user_db(user_id: str, encryption_key: bytes):
    with _conn_lock:
        conn = _user_connections.pop(user_id, None)
        if not conn:
            return
        try:
            raw_bytes = conn.serialize()
            encrypted = encrypt_bytes(raw_bytes, encryption_key)
            enc_path = get_user_enc_file_path(user_id)
            tmp_path = enc_path + ".tmp"
            with open(tmp_path, "wb") as f:
                f.write(encrypted)
            os.replace(tmp_path, enc_path)
            conn.close()
        except Exception as e:
            print(f"[ERROR] persist_and_close_user_db for user {user_id}: {e}")


def persist_all_active_users():
    """Called on server shutdown or periodic flush."""
    with _auth_lock:
        user_keys = {s["user_id"]: s["key"] for s in _sessions.values()}
    for uid, key in user_keys.items():
        try:
            persist_user_db(uid, key)
        except Exception as e:
            print(f"[WARN] Failed to flush user DB for {uid}: {e}")


def count_users() -> int:
    conn = get_users_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT COUNT(*) FROM users")
        return cur.fetchone()[0]
    finally:
        conn.close()


def find_user_by_username(username: str) -> Optional[sqlite3.Row]:
    conn = get_users_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT * FROM users WHERE LOWER(username) = LOWER(?)", (username.strip(),))
        return cur.fetchone()
    finally:
        conn.close()


def find_user_by_id(user_id: str) -> Optional[sqlite3.Row]:
    conn = get_users_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT * FROM users WHERE id = ?", (user_id,))
        return cur.fetchone()
    finally:
        conn.close()


def create_user(username: str, password: str, role: str = "user", email: str = "") -> Tuple[bool, str]:
    username = username.strip()
    if not username:
        return False, "Benutzername darf nicht leer sein"
    if len(password) < 6:
        return False, "Passwort muss mindestens 6 Zeichen lang sein"
    if role not in ("admin", "user"):
        return False, "Ungültige Rolle"

    existing = find_user_by_username(username)
    if existing:
        return False, f"Benutzername '{username}' ist bereits vergeben"

    user_id = secrets.token_hex(16)
    pw_salt = os.urandom(16)
    enc_salt = os.urandom(16)
    pw_hash = hash_password(password, pw_salt)

    conn = get_users_db()
    try:
        with conn:
            conn.execute("""
            INSERT INTO users (id, username, email, password_hash, password_salt, encryption_salt, role)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """, (user_id, username, email.strip(), pw_hash, pw_salt.hex(), enc_salt.hex(), role))
        
        # Initialize encrypted DB for user
        enc_key = derive_encryption_key(password, enc_salt)
        get_user_db_connection(user_id, enc_key)
        persist_user_db(user_id, enc_key)

        return True, user_id
    except Exception as e:
        return False, f"Fehler beim Erstellen des Benutzers: {e}"
    finally:
        conn.close()


def authenticate_user(username: str, password: str) -> Tuple[Optional[sqlite3.Row], Optional[bytes], str]:
    """
    Returns (user_row, encryption_key, error_message).
    """
    user = find_user_by_username(username)
    if not user:
        return None, None, "Ungültiger Benutzername oder Passwort"
    
    if not user["is_active"]:
        return None, None, "Dieses Benutzerkonto ist deaktiviert"

    pw_salt = bytes.fromhex(user["password_salt"])
    expected_hash = user["password_hash"]
    given_hash = hash_password(password, pw_salt)

    if not hmac.compare_digest(expected_hash, given_hash):
        # Update failed login attempts
        conn = get_users_db()
        try:
            with conn:
                conn.execute("UPDATE users SET failed_login_attempts = failed_login_attempts + 1 WHERE id = ?", (user["id"],))
        finally:
            conn.close()
        return None, None, "Ungültiger Benutzername oder Passwort"

    # Reset failed attempts and update last_login_at
    conn = get_users_db()
    try:
        with conn:
            conn.execute("UPDATE users SET failed_login_attempts = 0, last_login_at = CURRENT_TIMESTAMP WHERE id = ?", (user["id"],))
    finally:
        conn.close()

    enc_salt = bytes.fromhex(user["encryption_salt"])
    enc_key = derive_encryption_key(password, enc_salt)
    return user, enc_key, ""


def migrate_existing_database_to_first_admin(admin_username: str, admin_password: str, email: str = "") -> Tuple[bool, str]:
    """
    If data/vaukash.db exists and users table is empty,
    migrates vaukash.db to the first admin's encrypted database.
    """
    init_users_db()
    if count_users() > 0:
        return False, "Es sind bereits Benutzer registriert."

    user_id = secrets.token_hex(16)
    pw_salt = os.urandom(16)
    enc_salt = os.urandom(16)
    pw_hash = hash_password(admin_password, pw_salt)

    legacy_db_path = os.path.join(DATA_DIR, "vaukash.db")
    raw_data = None
    if os.path.exists(legacy_db_path) and os.path.getsize(legacy_db_path) > 0:
        # Checkpoint WAL first
        try:
            conn_legacy = sqlite3.connect(legacy_db_path)
            conn_legacy.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            conn_legacy.execute("PRAGMA journal_mode = DELETE")
            conn_legacy.commit()
            conn_legacy.close()
        except Exception as e:
            print(f"[WARN] Could not checkpoint legacy DB: {e}")

        with open(legacy_db_path, "rb") as f:
            raw_data = f.read()

    conn = get_users_db()
    try:
        with conn:
            conn.execute("""
            INSERT INTO users (id, username, email, password_hash, password_salt, encryption_salt, role)
            VALUES (?, ?, ?, ?, ?, ?, 'admin')
            """, (user_id, admin_username, email, pw_hash, pw_salt.hex(), enc_salt.hex()))

        enc_key = derive_encryption_key(admin_password, enc_salt)
        enc_path = get_user_enc_file_path(user_id)

        if raw_data and len(raw_data) > 100 and raw_data.startswith(b"SQLite format 3\x00"):
            if raw_data[18] != 1 or raw_data[19] != 1:
                ba = bytearray(raw_data)
                ba[18] = 1
                ba[19] = 1
                raw_data = bytes(ba)
            encrypted = encrypt_bytes(raw_data, enc_key)
            with open(enc_path, "wb") as f:
                f.write(encrypted)
            print(f"[INFO] Migrated existing data/vaukash.db ({len(raw_data)} bytes) to admin {admin_username} ({user_id})")
        else:
            # Initialize empty
            get_user_db_connection(user_id, enc_key)
            persist_user_db(user_id, enc_key)

        return True, user_id
    except Exception as e:
        return False, f"Fehler bei Migration: {e}"
    finally:
        conn.close()


def list_users() -> list:
    conn = get_users_db()
    try:
        cur = conn.cursor()
        cur.execute("""
            SELECT id, username, email, role, is_active, created_at, last_login_at
            FROM users
            ORDER BY created_at ASC
        """)
        return [dict(r) for r in cur.fetchall()]
    finally:
        conn.close()


def update_user_role(user_id: str, new_role: str) -> Tuple[bool, str]:
    if new_role not in ("admin", "user"):
        return False, "Ungültige Rolle"
    conn = get_users_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT role FROM users WHERE id = ?", (user_id,))
        row = cur.fetchone()
        if not row:
            return False, "Benutzer nicht gefunden"
        if row["role"] == "admin" and new_role != "admin":
            cur.execute("SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?", (user_id,))
            remaining = cur.fetchone()[0]
            if remaining == 0:
                return False, "Der letzte aktive Administrator kann nicht herabgestuft werden."
        with conn:
            conn.execute("UPDATE users SET role = ? WHERE id = ?", (new_role, user_id))
        return True, "Rolle aktualisiert"
    except Exception as e:
        return False, str(e)
    finally:
        conn.close()


def update_user_status(user_id: str, is_active: bool) -> Tuple[bool, str]:
    conn = get_users_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT role FROM users WHERE id = ?", (user_id,))
        row = cur.fetchone()
        if not row:
            return False, "Benutzer nicht gefunden"
        if not is_active and row["role"] == "admin":
            cur.execute("SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?", (user_id,))
            remaining = cur.fetchone()[0]
            if remaining == 0:
                return False, "Der letzte aktive Administrator kann nicht deaktiviert werden."
        with conn:
            conn.execute("UPDATE users SET is_active = ? WHERE id = ?", (1 if is_active else 0, user_id))
        return True, "Status aktualisiert"
    except Exception as e:
        return False, str(e)
    finally:
        conn.close()


def delete_user(user_id: str) -> Tuple[bool, str]:
    # Ensure cannot delete the last active admin
    conn = get_users_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT role FROM users WHERE id = ?", (user_id,))
        row = cur.fetchone()
        if not row:
            return False, "Benutzer nicht gefunden"
        if row["role"] == "admin":
            cur.execute("SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = 1 AND id != ?", (user_id,))
            remaining_admins = cur.fetchone()[0]
            if remaining_admins == 0:
                return False, "Der letzte aktive Administrator kann nicht gelöscht werden."

        with _conn_lock:
            if user_id in _user_connections:
                conn_user = _user_connections.pop(user_id)
                try:
                    conn_user.close()
                except Exception:
                    pass

        with _auth_lock:
            to_del = [tok for tok, s in _sessions.items() if s["user_id"] == user_id]
            for tok in to_del:
                del _sessions[tok]

        with conn:
            conn.execute("DELETE FROM users WHERE id = ?", (user_id,))

        enc_path = get_user_enc_file_path(user_id)
        if os.path.exists(enc_path):
            try:
                os.remove(enc_path)
            except Exception:
                pass

        return True, "Benutzer gelöscht"
    except Exception as e:
        return False, str(e)
    finally:
        conn.close()


def change_user_password(user_id: str, old_password: str, new_password: str) -> Tuple[bool, str, Optional[bytes]]:
    """
    Changes a user's password, re-derives encryption key, re-encrypts the user's DB file,
    and updates active sessions with the new key.
    Returns (success, message, new_key).
    """
    if len(new_password) < 6:
        return False, "Das neue Passwort muss mindestens 6 Zeichen lang sein.", None

    conn = get_users_db()
    try:
        cur = conn.cursor()
        cur.execute("SELECT * FROM users WHERE id = ?", (user_id,))
        user = cur.fetchone()
        if not user:
            return False, "Benutzer nicht gefunden", None

        # Verify old password
        pw_salt = bytes.fromhex(user["password_salt"])
        expected_hash = hash_password(old_password, pw_salt)
        if not hmac.compare_digest(expected_hash, user["password_hash"]):
            return False, "Das aktuelle Passwort ist nicht korrekt.", None

        # Old encryption key
        old_enc_salt = bytes.fromhex(user["encryption_salt"])
        old_enc_key = derive_encryption_key(old_password, old_enc_salt)

        # Ensure we have the user's active SQLite connection and fresh state
        user_conn = get_user_db_connection(user_id, old_enc_key)

        # Prepare new password credentials
        new_pw_salt = os.urandom(16)
        new_pw_hash = hash_password(new_password, new_pw_salt)
        new_enc_salt = os.urandom(16)
        new_enc_key = derive_encryption_key(new_password, new_enc_salt)

        # Persist DB with new encryption key
        persist_user_db(user_id, new_enc_key)

        # Update user record in users.db
        with conn:
            conn.execute("""
                UPDATE users
                SET password_hash = ?, password_salt = ?, encryption_salt = ?
                WHERE id = ?
            """, (new_pw_hash, new_pw_salt.hex(), new_enc_salt.hex(), user_id))

        # Update any active sessions for this user with the new encryption key
        with _auth_lock:
            for s in _sessions.values():
                if s["user_id"] == user_id:
                    s["key"] = new_enc_key

        return True, "Passwort erfolgreich geändert und Datenbank neu verschlüsselt.", new_enc_key
    except Exception as e:
        logger.error("Fehler bei change_user_password: %s", e)
        return False, f"Fehler bei der Passwortänderung: {e}", None
    finally:
        conn.close()


