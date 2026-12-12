"""Neon PostgreSQL persistence for notes, agreements, comparisons, and version history."""

import os
from typing import Any

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS records (
    id TEXT PRIMARY KEY,
    source_json JSONB NOT NULL,
    audio_key TEXT,
    agreement_json JSONB,
    next_id INTEGER NOT NULL DEFAULT 1,
    comparison_json JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agreement_versions (
    id SERIAL PRIMARY KEY,
    agreement_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version >= 1),
    status TEXT NOT NULL CHECK (length(trim(status)) > 0),
    snapshot_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (agreement_id, version)
);

CREATE TABLE IF NOT EXISTS approval_records (
    id SERIAL PRIMARY KEY,
    agreement_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version >= 1),
    decision TEXT NOT NULL CHECK (length(trim(decision)) > 0),
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (agreement_id, version, decision)
);

CREATE TABLE IF NOT EXISTS agreement_notes (
    agreement_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    note_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (agreement_id, note_id)
);
"""

_UPSERT_RECORD_SQL = """
INSERT INTO records (id, source_json, audio_key, agreement_json, next_id, comparison_json)
VALUES (%s, %s, %s, %s, %s, %s)
ON CONFLICT (id) DO UPDATE SET
    source_json = EXCLUDED.source_json,
    audio_key = COALESCE(EXCLUDED.audio_key, records.audio_key),
    agreement_json = EXCLUDED.agreement_json,
    next_id = EXCLUDED.next_id,
    comparison_json = EXCLUDED.comparison_json,
    updated_at = NOW()
"""

_INSERT_VERSION_SQL = """
INSERT INTO agreement_versions (agreement_id, version, status, snapshot_json)
VALUES (%s, %s, %s, %s)
ON CONFLICT (agreement_id, version) DO NOTHING
"""


def _dsn(name: str) -> str:
    return os.getenv(name, "").strip().strip('"').strip("'")


def db_enabled() -> bool:
    """Return True when Postgres connection strings are configured."""
    if os.getenv("SCOPEDIFF_DISABLE_PERSISTENCE") == "1":
        return False
    return bool(_dsn("DATABASE_URL_POOLED") or _dsn("DATABASE_URL"))


def direct_dsn() -> str:
    """Direct (non-pooled) connection string for schema migrations."""
    return _dsn("DATABASE_URL") or _dsn("DATABASE_URL_POOLED")


def pooled_dsn() -> str:
    """Pooled connection string for application queries."""
    return _dsn("DATABASE_URL_POOLED") or _dsn("DATABASE_URL")


def _record_params(
    key: str,
    source_json: dict[str, Any],
    audio_key: str | None,
    agreement_json: dict[str, Any] | None,
    next_id: int,
    comparison_json: dict[str, Any] | None,
) -> tuple[Any, ...]:
    return (
        key,
        Jsonb(source_json),
        audio_key,
        Jsonb(agreement_json) if agreement_json is not None else None,
        next_id,
        Jsonb(comparison_json) if comparison_json is not None else None,
    )


def init_schema() -> None:
    """Create tables if they do not exist using the direct connection."""
    if not db_enabled():
        return
    with psycopg.connect(direct_dsn(), autocommit=True, connect_timeout=10) as conn:
        conn.execute(_SCHEMA_SQL)


def upsert_record(
    key: str,
    source_json: dict[str, Any],
    audio_key: str | None,
    agreement_json: dict[str, Any] | None,
    next_id: int,
    comparison_json: dict[str, Any] | None,
) -> None:
    """Insert or update a workspace record."""
    if next_id < 1:
        raise ValueError("next_id must be >= 1")
    with psycopg.connect(pooled_dsn(), autocommit=True, connect_timeout=10) as conn:
        conn.execute(
            _UPSERT_RECORD_SQL,
            _record_params(key, source_json, audio_key, agreement_json, next_id, comparison_json),
        )


def confirm_record(
    key: str,
    source_json: dict[str, Any],
    audio_key: str | None,
    agreement_json: dict[str, Any],
    next_id: int,
    comparison_json: dict[str, Any] | None,
    version: int = 1,
    status: str = "confirmed",
) -> None:
    """Atomically persist a confirmed baseline record and its immutable version snapshot."""
    if version < 1:
        raise ValueError("version must be >= 1")
    if not status or not status.strip():
        raise ValueError("status must be non-empty")
    with psycopg.connect(pooled_dsn(), connect_timeout=10) as conn:
        with conn.transaction():
            conn.execute(
                _UPSERT_RECORD_SQL,
                _record_params(key, source_json, audio_key, agreement_json, next_id, comparison_json),
            )
            conn.execute(
                _INSERT_VERSION_SQL,
                (key, version, status, Jsonb(agreement_json)),
            )


def get_record(key: str) -> dict[str, Any] | None:
    """Fetch a workspace record by ID, or None if not found."""
    with psycopg.connect(pooled_dsn(), row_factory=dict_row, connect_timeout=10) as conn:
        row = conn.execute(
            """
            SELECT id, source_json, audio_key, agreement_json, next_id, comparison_json
            FROM records
            WHERE id = %s
            """,
            (key,),
        ).fetchone()
    return dict(row) if row else None


def save_version(
    agreement_id: str,
    version: int,
    status: str,
    snapshot_json: dict[str, Any],
) -> None:
    """Persist an immutable agreement version snapshot (no-op if version already exists)."""
    if version < 1:
        raise ValueError("version must be >= 1")
    if not status or not status.strip():
        raise ValueError("status must be non-empty")
    with psycopg.connect(pooled_dsn(), autocommit=True, connect_timeout=10) as conn:
        conn.execute(
            _INSERT_VERSION_SQL,
            (agreement_id, version, status, Jsonb(snapshot_json)),
        )


def list_versions(agreement_id: str) -> list[dict[str, Any]]:
    """Return all recorded versions for an agreement ordered by version."""
    with psycopg.connect(pooled_dsn(), row_factory=dict_row, connect_timeout=10) as conn:
        rows = conn.execute(
            """
            SELECT version, status, snapshot_json, created_at
            FROM agreement_versions
            WHERE agreement_id = %s
            ORDER BY version ASC
            """,
            (agreement_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def delete_record(key: str) -> None:
    """Delete a workspace record (cascades to agreement_versions, approval_records, agreement_notes)."""
    with psycopg.connect(pooled_dsn(), autocommit=True, connect_timeout=10) as conn:
        conn.execute("DELETE FROM records WHERE id = %s", (key,))


def save_comparison(
    key: str,
    source_json: dict[str, Any],
    audio_key: str | None,
    agreement_json: dict[str, Any] | None,
    next_id: int,
    comparison_json: dict[str, Any],
    note_id: str,
) -> None:
    """Atomically save a new comparison on the agreement and link the voice note ID."""
    if next_id < 1:
        raise ValueError("next_id must be >= 1")
    with psycopg.connect(pooled_dsn(), connect_timeout=10) as conn:
        with conn.transaction():
            conn.execute(
                _UPSERT_RECORD_SQL,
                _record_params(key, source_json, audio_key, agreement_json, next_id, comparison_json),
            )
            conn.execute(
                """
                INSERT INTO agreement_notes (agreement_id, note_id)
                VALUES (%s, %s)
                ON CONFLICT (agreement_id, note_id) DO NOTHING
                """,
                (key, note_id),
            )


def record_agreement_note(agreement_id: str, note_id: str) -> None:
    """Link a compared voice note ID to an agreement for historical Q&A evidence."""
    with psycopg.connect(pooled_dsn(), autocommit=True, connect_timeout=10) as conn:
        conn.execute(
            """
            INSERT INTO agreement_notes (agreement_id, note_id)
            VALUES (%s, %s)
            ON CONFLICT (agreement_id, note_id) DO NOTHING
            """,
            (agreement_id, note_id),
        )


def list_agreement_notes(agreement_id: str) -> list[str]:
    """Return all voice note IDs previously compared against this agreement."""
    with psycopg.connect(pooled_dsn(), row_factory=dict_row, connect_timeout=10) as conn:
        rows = conn.execute(
            """
            SELECT note_id
            FROM agreement_notes
            WHERE agreement_id = %s
            ORDER BY created_at ASC
            """,
            (agreement_id,),
        ).fetchall()
    return [row["note_id"] for row in rows]


def save_approval(agreement_id: str, version: int, decision: str) -> None:
    """Record a formal client approval decision idempotently."""
    if version < 1:
        raise ValueError("version must be >= 1")
    if not decision or not decision.strip():
        raise ValueError("decision must be non-empty")
    with psycopg.connect(pooled_dsn(), autocommit=True, connect_timeout=10) as conn:
        conn.execute(
            """
            INSERT INTO approval_records (agreement_id, version, decision)
            VALUES (%s, %s, %s)
            ON CONFLICT (agreement_id, version, decision) DO NOTHING
            """,
            (agreement_id, version, decision.strip()),
        )


def list_approvals(agreement_id: str) -> list[dict[str, Any]]:
    """Return all recorded approval decisions ordered chronologically."""
    with psycopg.connect(pooled_dsn(), row_factory=dict_row, connect_timeout=10) as conn:
        rows = conn.execute(
            """
            SELECT id, version, decision, recorded_at
            FROM approval_records
            WHERE agreement_id = %s
            ORDER BY recorded_at ASC, id ASC
            """,
            (agreement_id,),
        ).fetchall()
    return [dict(row) for row in rows]
