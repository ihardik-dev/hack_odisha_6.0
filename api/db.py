"""Neon PostgreSQL persistence for notes, agreements, versions, approvals, and share links."""

import os
from typing import Any

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb


class ConflictError(Exception):
    """Raised when an approval or update conflicts with newer state."""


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
    channel TEXT NOT NULL DEFAULT 'direct',
    draft_key TEXT NOT NULL DEFAULT '',
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (agreement_id, version, decision)
);

ALTER TABLE approval_records ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'direct';
ALTER TABLE approval_records ADD COLUMN IF NOT EXISTS draft_key TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS agreement_notes (
    agreement_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    note_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (agreement_id, note_id)
);

CREATE TABLE IF NOT EXISTS share_links (
    token TEXT PRIMARY KEY,
    agreement_id TEXT NOT NULL REFERENCES records(id) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version >= 1),
    revision INTEGER NOT NULL CHECK (revision >= 1),
    status TEXT NOT NULL CHECK (status IN ('draft', 'confirmed', 'approved')),
    draft_key TEXT NOT NULL,
    snapshot_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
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


def delete_agreement(agreement_id: str) -> dict[str, Any] | None:
    """Delete a saved agreement and return its metadata, or None if not found."""
    with psycopg.connect(pooled_dsn(), row_factory=dict_row, connect_timeout=10) as conn:
        row = conn.execute(
            """
            DELETE FROM records
            WHERE id = %s AND agreement_json IS NOT NULL
            RETURNING id, audio_key
            """,
            (agreement_id,),
        ).fetchone()
    return dict(row) if row else None


def list_agreements(limit: int = 50) -> list[dict[str, Any]]:
    """Return saved agreements ordered by most recently updated."""
    if limit < 1:
        raise ValueError("limit must be >= 1")
    with psycopg.connect(pooled_dsn(), row_factory=dict_row, connect_timeout=10) as conn:
        rows = conn.execute(
            """
            SELECT
                r.id,
                r.source_json,
                r.agreement_json,
                r.updated_at,
                COALESCE(MAX(v.version), (r.agreement_json->>'version')::int, 1) AS latest_version,
                MAX(CASE WHEN a.decision = 'approved' THEN a.version END) AS approved_version
            FROM records r
            LEFT JOIN agreement_versions v ON v.agreement_id = r.id
            LEFT JOIN approval_records a ON a.agreement_id = r.id
            WHERE r.agreement_json IS NOT NULL
            GROUP BY r.id, r.source_json, r.agreement_json, r.updated_at
            ORDER BY r.updated_at DESC
            LIMIT %s
            """,
            (limit,),
        ).fetchall()
    return [dict(row) for row in rows]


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


def save_comparison(
    key: str,
    source_json: dict[str, Any],
    audio_key: str | None,
    agreement_json: dict[str, Any] | None,
    next_id: int,
    comparison_json: dict[str, Any],
    note_id: str | None = None,
) -> None:
    """Atomically save a new comparison on the agreement and link any voice note ID."""
    if next_id < 1:
        raise ValueError("next_id must be >= 1")
    with psycopg.connect(pooled_dsn(), connect_timeout=10) as conn:
        with conn.transaction():
            conn.execute(
                _UPSERT_RECORD_SQL,
                _record_params(key, source_json, audio_key, agreement_json, next_id, comparison_json),
            )
            if note_id:
                conn.execute(
                    """
                    INSERT INTO agreement_notes (agreement_id, note_id)
                    VALUES (%s, %s)
                    ON CONFLICT (agreement_id, note_id) DO NOTHING
                    """,
                    (key, note_id),
                )


def delete_record(key: str) -> None:
    """Delete a workspace record (cascades to versions, approvals, notes, and share links)."""
    with psycopg.connect(pooled_dsn(), autocommit=True, connect_timeout=10) as conn:
        conn.execute("DELETE FROM records WHERE id = %s", (key,))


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


def save_approval(
    agreement_id: str,
    version: int,
    decision: str,
    channel: str = "direct",
    draft_key: str = "",
) -> None:
    """Record a formal client approval decision idempotently."""
    if version < 1:
        raise ValueError("version must be >= 1")
    if not decision or not decision.strip():
        raise ValueError("decision must be non-empty")
    with psycopg.connect(pooled_dsn(), autocommit=True, connect_timeout=10) as conn:
        conn.execute(
            """
            INSERT INTO approval_records (agreement_id, version, decision, channel, draft_key)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (agreement_id, version, decision) DO NOTHING
            """,
            (agreement_id, version, decision.strip(), channel, draft_key),
        )


def list_approvals(agreement_id: str) -> list[dict[str, Any]]:
    """Return all recorded approval decisions ordered chronologically."""
    with psycopg.connect(pooled_dsn(), row_factory=dict_row, connect_timeout=10) as conn:
        rows = conn.execute(
            """
            SELECT id, version, decision, channel, draft_key, recorded_at
            FROM approval_records
            WHERE agreement_id = %s
            ORDER BY recorded_at ASC, id ASC
            """,
            (agreement_id,),
        ).fetchall()
    return [dict(row) for row in rows]


def approve_version(
    agreement_id: str,
    target_version: int,
    expected_revision: int,
    draft_key: str,
    snapshot_json: dict[str, Any],
    decision: str = "approved",
    channel: str = "direct",
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Atomically approve the displayed draft/version under a row lock.

    Returns (version_row, approval_row). Repeated calls with the same draft_key on the
    latest approved version are idempotent; stale drafts or older versions raise ConflictError.
    """
    if target_version < 1 or expected_revision < 1:
        raise ValueError("version and revision must be >= 1")
    if not decision or not decision.strip():
        raise ValueError("decision must be non-empty")

    with psycopg.connect(pooled_dsn(), row_factory=dict_row, connect_timeout=10) as conn:
        with conn.transaction():
            rec = conn.execute(
                """
                SELECT id, agreement_json, comparison_json
                FROM records
                WHERE id = %s
                FOR UPDATE
                """,
                (agreement_id,),
            ).fetchone()
            if rec is None or rec["agreement_json"] is None:
                raise LookupError("Agreement not found.")

            ver_rows = conn.execute(
                """
                SELECT version, status, snapshot_json, created_at
                FROM agreement_versions
                WHERE agreement_id = %s
                ORDER BY version ASC
                """,
                (agreement_id,),
            ).fetchall()
            apr_rows = conn.execute(
                """
                SELECT id, version, decision, channel, draft_key, recorded_at
                FROM approval_records
                WHERE agreement_id = %s
                ORDER BY version ASC, id ASC
                """,
                (agreement_id,),
            ).fetchall()

            approved_rows = [r for r in ver_rows if r["status"] == "approved"]
            latest_approved_ver = max((int(r["version"]) for r in approved_rows), default=0)
            apr_by_ver = {int(a["version"]): dict(a) for a in apr_rows}

            for row in approved_rows:
                snap = row["snapshot_json"] or {}
                if snap.get("draft_key") == draft_key:
                    if int(row["version"]) == latest_approved_ver and int(row["version"]) == target_version:
                        return dict(row), apr_by_ver[int(row["version"])]
                    raise ConflictError("An older draft cannot overwrite a newer approval.")

            if target_version <= latest_approved_ver:
                raise ConflictError("An older draft cannot overwrite a newer approval.")

            live_agr = rec["agreement_json"]
            live_comp = rec["comparison_json"]
            if target_version == 1:
                if int(live_agr.get("revision") or 1) != expected_revision:
                    raise ConflictError("The draft changed. Reload the latest version before approving.")
            else:
                if (
                    not live_comp
                    or int(live_comp.get("base_version") or 0) + 1 != target_version
                    or int(live_comp.get("revision") or 0) != expected_revision
                ):
                    raise ConflictError("The draft changed. Reload the latest version before approving.")

            if target_version == 1 and any(int(r["version"]) == 1 for r in ver_rows):
                saved_ver = conn.execute(
                    """
                    UPDATE agreement_versions
                    SET status = 'approved', snapshot_json = %s
                    WHERE agreement_id = %s AND version = 1
                    RETURNING version, status, snapshot_json, created_at
                    """,
                    (Jsonb(snapshot_json), agreement_id),
                ).fetchone()
            else:
                saved_ver = conn.execute(
                    """
                    INSERT INTO agreement_versions (agreement_id, version, status, snapshot_json)
                    VALUES (%s, %s, 'approved', %s)
                    RETURNING version, status, snapshot_json, created_at
                    """,
                    (agreement_id, target_version, Jsonb(snapshot_json)),
                ).fetchone()

            if target_version == 1 and live_agr.get("status") == "draft":
                conn.execute(
                    """
                    UPDATE records
                    SET agreement_json = jsonb_set(agreement_json, '{status}', '"confirmed"'),
                        updated_at = NOW()
                    WHERE id = %s
                    """,
                    (agreement_id,),
                )

            saved_apr = conn.execute(
                """
                INSERT INTO approval_records (agreement_id, version, decision, channel, draft_key)
                VALUES (%s, %s, %s, %s, %s)
                ON CONFLICT (agreement_id, version, decision) DO UPDATE SET
                    decision = EXCLUDED.decision
                RETURNING id, version, decision, channel, draft_key, recorded_at
                """,
                (agreement_id, target_version, decision.strip(), channel, draft_key),
            ).fetchone()

            return dict(saved_ver), dict(saved_apr)


def save_share_link(
    token: str,
    agreement_id: str,
    version: int,
    revision: int,
    status: str,
    draft_key: str,
    snapshot_json: dict[str, Any],
) -> None:
    """Persist a version-specific share link."""
    with psycopg.connect(pooled_dsn(), autocommit=True, connect_timeout=10) as conn:
        conn.execute(
            """
            INSERT INTO share_links (token, agreement_id, version, revision, status, draft_key, snapshot_json)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            """,
            (token, agreement_id, version, revision, status, draft_key, Jsonb(snapshot_json)),
        )


def get_share_link(token: str) -> dict[str, Any] | None:
    """Fetch a share link by token, or None if not found."""
    with psycopg.connect(pooled_dsn(), row_factory=dict_row, connect_timeout=10) as conn:
        row = conn.execute(
            """
            SELECT token, agreement_id, version, revision, status, draft_key, snapshot_json, created_at
            FROM share_links
            WHERE token = %s
            """,
            (token,),
        ).fetchone()
    return dict(row) if row else None


def list_agreements(limit: int = 50) -> list[dict[str, Any]]:
    """Return saved agreements ordered by most recently updated."""
    if limit < 1:
        raise ValueError("limit must be >= 1")
    with psycopg.connect(pooled_dsn(), row_factory=dict_row, connect_timeout=10) as conn:
        rows = conn.execute(
            """
            SELECT
                r.id,
                r.source_json,
                r.agreement_json,
                r.updated_at,
                COALESCE(MAX(v.version), (r.agreement_json->>'version')::int, 1) AS latest_version,
                MAX(CASE WHEN a.decision = 'approved' THEN a.version END) AS approved_version
            FROM records r
            LEFT JOIN agreement_versions v ON v.agreement_id = r.id
            LEFT JOIN approval_records a ON a.agreement_id = r.id
            WHERE r.agreement_json IS NOT NULL
            GROUP BY r.id, r.source_json, r.agreement_json, r.updated_at
            ORDER BY r.updated_at DESC
            LIMIT %s
            """,
            (limit,),
        ).fetchall()
    return [dict(row) for row in rows]
