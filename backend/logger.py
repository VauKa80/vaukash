"""
Structured in-memory and file logging system for VauKash.
Captures system, API, import, and FinTS background activity.
"""

import os
import sys
import logging
import threading
from datetime import datetime
from collections import deque

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOG_FILE = os.environ.get("LOG_FILE", os.path.join(BASE_DIR, "server.log"))
MAX_LOG_ENTRIES = int(os.environ.get("MAX_LOG_ENTRIES", "2000"))

class MemoryLogHandler(logging.Handler):
    """
    Thread-safe in-memory ring buffer holding the most recent log records
    as structured dictionaries for UI streaming and diagnostic inspection.
    """
    def __init__(self, maxlen=MAX_LOG_ENTRIES):
        super().__init__()
        self.buffer = deque(maxlen=maxlen)
        self._buffer_lock = threading.RLock()
        self._next_id = 1

    def emit(self, record):
        try:
            msg = self.format(record)
            details = None
            if record.exc_info:
                details = self.formatException(record.exc_info)

            created_dt = datetime.fromtimestamp(record.created)
            time_str = created_dt.strftime("%Y-%m-%d %H:%M:%S")

            entry = {
                "id": 0,
                "timestamp": time_str,
                "level": record.levelname,
                "logger": record.name,
                "message": record.getMessage(),
                "formatted": msg,
                "details": details
            }

            with self._buffer_lock:
                entry["id"] = self._next_id
                self._next_id += 1
                self.buffer.append(entry)
        except Exception:
            self.handleError(record)

    def get_logs(self, limit=200, level=None, search=None, since_id=None):
        """
        Retrieves filtered logs from memory buffer.
        """
        with self._buffer_lock:
            items = list(self.buffer)
            total_buffer = len(items)
            latest_id = self._next_id - 1
            counts = {
                "DEBUG": 0,
                "INFO": 0,
                "WARNING": 0,
                "ERROR": 0,
                "CRITICAL": 0
            }
            for it in items:
                counts[it["level"]] = counts.get(it["level"], 0) + 1

        # Filter by since_id if provided (for real-time delta updates)
        if since_id is not None:
            try:
                sid = int(since_id)
                items = [x for x in items if x["id"] > sid]
            except (ValueError, TypeError):
                pass

        # Filter by level
        if level and level.upper() != "ALL":
            lvl = level.upper()
            if lvl == "ERRORS_AND_WARNINGS":
                items = [x for x in items if x["level"] in ("ERROR", "CRITICAL", "WARNING")]
            else:
                items = [x for x in items if x["level"] == lvl]

        # Filter by search string
        if search:
            q = search.lower().strip()
            items = [
                x for x in items
                if q in x["message"].lower()
                or (x["details"] and q in x["details"].lower())
                or q in x["logger"].lower()
                or q in x["timestamp"].lower()
            ]

        total_matching = len(items)
        if limit and limit > 0:
            items = items[-limit:]

        return {
            "logs": items,
            "total_matching": total_matching,
            "total_buffer": total_buffer,
            "level_counts": counts,
            "latest_id": latest_id
        }

    def clear(self):
        with self._buffer_lock:
            self.buffer.clear()

    def get_raw_text(self, level=None, search=None):
        data = self.get_logs(limit=MAX_LOG_ENTRIES, level=level, search=search)
        lines = []
        for entry in data["logs"]:
            line = f"[{entry['timestamp']}] [{entry['level']:<7}] [{entry['logger']}] {entry['message']}"
            lines.append(line)
            if entry["details"]:
                lines.append(entry["details"])
        return "\n".join(lines)


# Singleton Memory Handler instance
memory_handler = MemoryLogHandler(maxlen=MAX_LOG_ENTRIES)
formatter = logging.Formatter(
    fmt="[%(asctime)s] [%(levelname)s] [%(name)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S"
)
memory_handler.setFormatter(formatter)

# File handler for permanent log recording
file_handler = None
try:
    log_dir = os.path.dirname(os.path.abspath(LOG_FILE))
    if log_dir:
        os.makedirs(log_dir, exist_ok=True)
    file_handler = logging.FileHandler(LOG_FILE, mode="a", encoding="utf-8")
    file_handler.setFormatter(formatter)
except Exception as e:
    sys.stderr.write(f"Warning: Could not initialize log file at {LOG_FILE}: {e}\n")

# Console handler for terminal output
console_handler = logging.StreamHandler(sys.stdout)
console_handler.setFormatter(formatter)

# Configure Root Logger so third-party logs (e.g. fints) are also captured
root_logger = logging.getLogger()
log_level_env = os.environ.get("LOG_LEVEL", "INFO").upper()
root_level = getattr(logging, log_level_env, logging.INFO)
root_logger.setLevel(root_level)

# Avoid duplicate handlers if module is reloaded
existing_handler_types = [type(h) for h in root_logger.handlers]
if MemoryLogHandler not in existing_handler_types:
    root_logger.addHandler(memory_handler)
if file_handler and logging.FileHandler not in existing_handler_types:
    root_logger.addHandler(file_handler)
if logging.StreamHandler not in existing_handler_types:
    root_logger.addHandler(console_handler)

# Specific logger for application events
logger = logging.getLogger("vaukash")
logger.setLevel(logging.DEBUG)

def get_logs(limit=200, level=None, search=None, since_id=None):
    return memory_handler.get_logs(limit=limit, level=level, search=search, since_id=since_id)

def clear_logs():
    memory_handler.clear()
    logger.info("Log-Historie im Speicher wurde geleert.")

def get_raw_logs(level=None, search=None):
    return memory_handler.get_raw_text(level=level, search=search)
