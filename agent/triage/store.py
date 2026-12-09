"""SQLite persistence: incidents, their timelines, the audit log and chaos log."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS incidents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    status TEXT NOT NULL,              -- open | awaiting_approval | remediating | escalated | resolved
    started_at REAL NOT NULL,          -- first anomalous tick
    detected_at REAL NOT NULL,         -- incident opened
    diagnosed_at REAL,
    action_at REAL,
    resolved_at REAL,
    root TEXT,
    hypothesis TEXT,
    confidence REAL,
    diagnosis_json TEXT,
    explanation TEXT,
    explanation_source TEXT,
    report_md TEXT
);
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    incident_id INTEGER NOT NULL REFERENCES incidents(id),
    ts REAL NOT NULL,
    kind TEXT NOT NULL,
    message TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    incident_id INTEGER,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    params_json TEXT NOT NULL,
    outcome TEXT NOT NULL,             -- executed | failed | blocked | denied
    detail TEXT
);
CREATE TABLE IF NOT EXISTS chaos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    fault TEXT NOT NULL,
    detail TEXT
);
-- Earned autonomy: one row per judged call (drill or real incident).
CREATE TABLE IF NOT EXISTS trust_evidence (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    klass TEXT NOT NULL,
    ok INTEGER NOT NULL,
    source TEXT NOT NULL,              -- drill | human | verify
    incident_id INTEGER,
    drill_id INTEGER,
    detail TEXT
);
CREATE TABLE IF NOT EXISTS trust_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts REAL NOT NULL,
    klass TEXT NOT NULL,
    kind TEXT NOT NULL,                -- promoted | demoted | held | released
    detail TEXT
);
CREATE TABLE IF NOT EXISTS trust_holds (
    klass TEXT PRIMARY KEY,
    ts REAL NOT NULL,
    actor TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS drills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at REAL NOT NULL,
    ended_at REAL,
    fault TEXT NOT NULL,
    expected_root TEXT NOT NULL,
    expected_action TEXT NOT NULL,
    incident_id INTEGER,
    diagnosed_root TEXT,
    diagnosed_action TEXT,
    klass TEXT,
    autonomous INTEGER,
    detect_s REAL,
    diagnose_s REAL,
    recover_s REAL,
    outcome TEXT,                      -- pass | wrong_root | wrong_action | not_recovered | missed | aborted
    detail TEXT
);
"""

# Columns added after the first release; added in place on existing databases.
MIGRATIONS = [
    ("incidents", "drill_id", "INTEGER"),
    ("incidents", "autonomy_json", "TEXT"),
    ("incidents", "verified", "INTEGER"),
    ("audit", "drill", "INTEGER NOT NULL DEFAULT 0"),
]

DRILL_FIELDS = {
    "ended_at", "incident_id", "diagnosed_root", "diagnosed_action", "klass", "autonomous",
    "detect_s", "diagnose_s", "recover_s", "outcome", "detail",
}

INCIDENT_FIELDS = {
    "status", "diagnosed_at", "action_at", "resolved_at", "root", "hypothesis", "confidence",
    "diagnosis_json", "explanation", "explanation_source", "report_md", "autonomy_json", "verified",
}


class Store:
    def __init__(self, path: str) -> None:
        if path != ":memory:":
            os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._db.row_factory = sqlite3.Row
        self._lock = threading.Lock()
        with self._lock:
            self._db.executescript(SCHEMA)
            for table, col, decl in MIGRATIONS:
                cols = {r[1] for r in self._db.execute(f"PRAGMA table_info({table})")}
                if col not in cols:
                    self._db.execute(f"ALTER TABLE {table} ADD COLUMN {col} {decl}")
            self._db.commit()

    def _exec(self, sql: str, args: tuple = ()) -> sqlite3.Cursor:
        with self._lock:
            cur = self._db.execute(sql, args)
            self._db.commit()
            return cur

    def _all(self, sql: str, args: tuple = ()) -> list[dict]:
        with self._lock:
            return [dict(r) for r in self._db.execute(sql, args).fetchall()]

    # incidents ---------------------------------------------------------
    def open_incident(self, started_at: float, detected_at: float, drill_id: int | None = None) -> int:
        cur = self._exec(
            "INSERT INTO incidents (status, started_at, detected_at, drill_id) VALUES ('open', ?, ?, ?)",
            (started_at, detected_at, drill_id),
        )
        return int(cur.lastrowid)

    def update_incident(self, incident_id: int, **fields: Any) -> None:
        unknown = set(fields) - INCIDENT_FIELDS
        if unknown:
            raise ValueError(f"unknown incident fields: {unknown}")
        if not fields:
            return
        cols = ", ".join(f"{k} = ?" for k in fields)
        self._exec(f"UPDATE incidents SET {cols} WHERE id = ?", (*fields.values(), incident_id))

    def get_incident(self, incident_id: int) -> dict | None:
        rows = self._all("SELECT * FROM incidents WHERE id = ?", (incident_id,))
        if not rows:
            return None
        inc = _decode(rows[0])
        inc["events"] = self._all(
            "SELECT ts, kind, message FROM events WHERE incident_id = ? ORDER BY id", (incident_id,)
        )
        return inc

    def list_incidents(self, limit: int = 50, offset: int = 0) -> tuple[list[dict], int]:
        rows = self._all("SELECT * FROM incidents ORDER BY id DESC LIMIT ? OFFSET ?", (limit, offset))
        total = self._all("SELECT COUNT(*) AS n FROM incidents")[0]["n"]
        return [_decode(r) for r in rows], total

    def add_event(self, incident_id: int, kind: str, message: str, ts: float | None = None) -> None:
        self._exec(
            "INSERT INTO events (incident_id, ts, kind, message) VALUES (?, ?, ?, ?)",
            (incident_id, ts or time.time(), kind, message),
        )

    # audit / chaos -----------------------------------------------------
    def audit(self, incident_id: int | None, actor: str, action: str, target: str, params: dict,
              outcome: str, detail: str = "", drill: bool = False) -> None:
        self._exec(
            "INSERT INTO audit (ts, incident_id, actor, action, target, params_json, outcome, detail, drill)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (time.time(), incident_id, actor, action, target, json.dumps(params), outcome, detail, int(drill)),
        )

    def list_audit(self, limit: int = 50, offset: int = 0) -> tuple[list[dict], int]:
        rows = self._all("SELECT * FROM audit ORDER BY id DESC LIMIT ? OFFSET ?", (limit, offset))
        for r in rows:
            r["params"] = json.loads(r.pop("params_json"))
        total = self._all("SELECT COUNT(*) AS n FROM audit")[0]["n"]
        return rows, total

    def executed_actions_since(self, target: str, since: float) -> list[dict]:
        """Real (non-drill) actions; fire drills are planned and don't count toward loop limits."""
        return self._all(
            "SELECT * FROM audit WHERE target = ? AND outcome = 'executed' AND drill = 0 AND ts >= ?"
            " ORDER BY ts",
            (target, since),
        )

    def log_chaos(self, fault: str, detail: str = "") -> None:
        self._exec("INSERT INTO chaos (ts, fault, detail) VALUES (?, ?, ?)", (time.time(), fault, detail))

    def list_chaos(self, limit: int = 20) -> list[dict]:
        return self._all("SELECT * FROM chaos ORDER BY id DESC LIMIT ?", (limit,))


    # trust ---------------------------------------------------------------
    def add_evidence(self, klass: str, ok: bool, source: str, incident_id: int | None = None,
                     drill_id: int | None = None, detail: str = "") -> None:
        self._exec(
            "INSERT INTO trust_evidence (ts, klass, ok, source, incident_id, drill_id, detail)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            (time.time(), klass, int(ok), source, incident_id, drill_id, detail),
        )

    def outcomes(self, klass: str, limit: int) -> list[bool]:
        """Most recent outcomes for a class, oldest first."""
        rows = self._all("SELECT ok FROM trust_evidence WHERE klass = ? ORDER BY id DESC LIMIT ?", (klass, limit))
        return [bool(r["ok"]) for r in reversed(rows)]

    def list_evidence(self, limit: int = 50) -> list[dict]:
        return self._all("SELECT * FROM trust_evidence ORDER BY id DESC LIMIT ?", (limit,))

    def evidence_counts(self) -> dict[str, dict[str, int]]:
        rows = self._all("SELECT klass, source, COUNT(*) AS n FROM trust_evidence GROUP BY klass, source")
        out: dict[str, dict[str, int]] = {}
        for r in rows:
            out.setdefault(r["klass"], {})[r["source"]] = r["n"]
        return out

    def add_trust_event(self, klass: str, kind: str, detail: str) -> None:
        self._exec("INSERT INTO trust_events (ts, klass, kind, detail) VALUES (?, ?, ?, ?)",
                   (time.time(), klass, kind, detail))

    def list_trust_events(self, limit: int = 20) -> list[dict]:
        return self._all("SELECT * FROM trust_events ORDER BY id DESC LIMIT ?", (limit,))

    def holds(self) -> dict[str, dict]:
        return {r["klass"]: r for r in self._all("SELECT * FROM trust_holds")}

    def set_hold(self, klass: str, actor: str, on: bool) -> None:
        if on:
            self._exec("INSERT OR REPLACE INTO trust_holds (klass, ts, actor) VALUES (?, ?, ?)",
                       (klass, time.time(), actor))
        else:
            self._exec("DELETE FROM trust_holds WHERE klass = ?", (klass,))

    def reset_trust(self) -> None:
        self._exec("DELETE FROM trust_evidence")
        self._exec("DELETE FROM trust_events")

    # drills ----------------------------------------------------------------
    def start_drill(self, fault: str, expected_root: str, expected_action: str) -> int:
        cur = self._exec(
            "INSERT INTO drills (started_at, fault, expected_root, expected_action) VALUES (?, ?, ?, ?)",
            (time.time(), fault, expected_root, expected_action),
        )
        return int(cur.lastrowid)

    def update_drill(self, drill_id: int, **fields: Any) -> None:
        unknown = set(fields) - DRILL_FIELDS
        if unknown:
            raise ValueError(f"unknown drill fields: {unknown}")
        if fields:
            cols = ", ".join(f"{k} = ?" for k in fields)
            self._exec(f"UPDATE drills SET {cols} WHERE id = ?", (*fields.values(), drill_id))

    def abort_unfinished_drills(self) -> None:
        """Drills cut short by an agent restart are marked as not scored."""
        self._exec("UPDATE drills SET outcome = 'aborted', ended_at = ?, detail = 'agent restarted during the drill'"
                   " WHERE outcome IS NULL", (time.time(),))

    def get_drill(self, drill_id: int) -> dict | None:
        rows = self._all("SELECT * FROM drills WHERE id = ?", (drill_id,))
        return rows[0] if rows else None

    def list_drills(self, limit: int = 10, offset: int = 0) -> tuple[list[dict], int]:
        rows = self._all("SELECT * FROM drills ORDER BY id DESC LIMIT ? OFFSET ?", (limit, offset))
        total = self._all("SELECT COUNT(*) AS n FROM drills")[0]["n"]
        return rows, total

    def all_drills(self, since_id: int = 0) -> list[dict]:
        return self._all("SELECT * FROM drills WHERE id > ? AND outcome IS NOT NULL ORDER BY id", (since_id,))


def _decode(row: dict) -> dict:
    raw = row.pop("diagnosis_json", None)
    row["diagnosis"] = json.loads(raw) if raw else None
    auto = row.pop("autonomy_json", None)
    row["autonomy"] = json.loads(auto) if auto else None
    return row
