"""Single-process hackathon workspace with Neon PostgreSQL & Object Storage persistence."""

import asyncio
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from secrets import token_urlsafe
from typing import Annotated, Any

from fastapi import APIRouter, File, Form, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field

from . import db, storage
from .agreements import (
    Agreement, Review, Source, SourceText, Term, apply_review, extract_terms, passages_for,
    split_terms, voice_source,
)
from .audio import normalize
from .comparison import (
    Comparison, DiffReview, ProposedAgreement, compare, interpret, proposed_version, review_changes,
)
from .pdf import extract_pdf, render_agreement_pdf
from .providers import Client, api_key
from .qa import AskQuestion, AskResponse, answer_agreement, answer_conversation
from .sharing import (
    AgreementVersion, ApprovalRequest, ShareLinkResponse, ShareRequest, VersionHistory,
    active_baseline, attach_changes_for_view, build_approval_info, build_version_view,
    draft_key_for, max_term_number, resolve_version_sources, resolve_versions,
)
from .speech import OutputFormat, Transcript, transcribe

router = APIRouter(prefix="/api", tags=["Agreements"])


@dataclass
class Record:
    source: Source
    audio: bytes | None = None
    audio_key: str | None = None
    agreement: Agreement | None = None
    next_id: int = 1
    comparison: Comparison | None = None
    compared_note_ids: list[str] = field(default_factory=list)
    versions: list[dict] = field(default_factory=list)
    approvals: list[dict] = field(default_factory=list)
    share_links: dict[str, dict[str, Any]] = field(default_factory=dict)


# Bound memory even with five-minute WAVs. A note and its draft share one lifetime.
records: dict[str, Record] = {}
MAX_RECORDS = 20


def _cache_record(key: str, record: Record) -> None:
    if key not in records and len(records) >= MAX_RECORDS:
        del records[next(iter(records))]
    records[key] = record


async def save(key: str, record: Record) -> None:
    if db.db_enabled():
        await asyncio.to_thread(
            db.upsert_record,
            key=key,
            source_json=record.source.model_dump(mode="json"),
            audio_key=record.audio_key,
            agreement_json=record.agreement.model_dump(mode="json") if record.agreement else None,
            next_id=record.next_id,
            comparison_json=record.comparison.model_dump(mode="json") if record.comparison else None,
        )
    _cache_record(key, record)


async def lookup(key: str) -> Record:
    if key in records:
        return records[key]
    if db.db_enabled():
        row = await asyncio.to_thread(db.get_record, key)
        if row is not None:
            record = Record(
                source=Source.model_validate(row["source_json"]),
                audio_key=row["audio_key"],
                agreement=Agreement.model_validate(row["agreement_json"]) if row["agreement_json"] else None,
                next_id=row["next_id"],
                comparison=Comparison.model_validate(row["comparison_json"]) if row["comparison_json"] else None,
            )
            _cache_record(key, record)
            return record
    raise HTTPException(404, "Source unavailable. It may have expired. Upload it again.")


class SavedTranscript(Transcript):
    note_id: str


async def upload_note(
    file: UploadFile, client: Client, style: OutputFormat, timed: bool
) -> SavedTranscript:
    wav, duration_ms = await normalize(file)
    note = await transcribe(client, wav, duration_ms, style, timed)
    key = token_urlsafe(24)
    if storage.storage_enabled():
        audio_key = await asyncio.to_thread(storage.upload_audio, key, wav)
        try:
            await save(key, Record(voice_source(note, key), audio_key=audio_key))
        except Exception:
            try:
                await asyncio.to_thread(storage.delete_object, audio_key)
            except Exception:
                pass
            raise
    else:
        await save(key, Record(voice_source(note, key), audio=wav))
    return SavedTranscript(**note.model_dump(), note_id=key)


@router.get("/notes/{note_id}/audio", response_class=Response, responses={
    200: {"content": {"audio/wav": {"schema": {"type": "string", "format": "binary"}}}},
})
async def play_note(note_id: str):
    record = await lookup(note_id)
    audio = record.audio
    if audio is None and record.audio_key and storage.storage_enabled():
        audio = await asyncio.to_thread(storage.download_audio, record.audio_key)
    if audio is None:
        raise HTTPException(404, "This source has no recording.")
    return Response(audio, media_type="audio/wav", headers={"Cache-Control": "no-store"})


class Specifications(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: SourceText = Field(examples=[
        "Table booking requires login. Email confirmations included. Payments excluded. "
        "Budget INR 15000. Delivery by 20 December."
    ])


class Confirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=1, examples=[1])


async def draft(client: Client, source: Source) -> Agreement:
    key = source.note_id or token_urlsafe(24)
    record = await lookup(key) if source.note_id else Record(source)
    if record.agreement:
        return record.agreement
    terms = await extract_terms(client, source)
    # A concurrent request may have completed while waiting for the provider.
    if source.note_id:
        record = await lookup(key)
        if record.agreement:
            return record.agreement
    agreement = Agreement(id=key, source=source, **split_terms(terms))
    await save(key, replace(record, agreement=agreement, next_id=len(terms) + 1))
    return agreement


@router.post("/contracts/extract")
async def preview_pdf(file: UploadFile) -> Source:
    """Preview the PDF text and page numbers without sending it to Qwen."""
    return await extract_pdf(file)


@router.post("/contracts/structure")
async def structure_text(body: Specifications, client: Client) -> Agreement:
    """Create an editable V1 from typed specifications."""
    return await draft(client, Source(kind="manual", passages=passages_for(body.text)))


async def _resolve_source(
    client: Client,
    file: UploadFile | None,
    text: SourceText | None,
    note_id: str | None,
) -> Source:
    """Resolve one upload, typed text, or saved voice note ID into a citation-bearing Source."""
    if sum(bool(value) for value in (file, text, note_id)) != 1:
        raise HTTPException(422, "Choose one file, typed specifications or an existing note ID.")
    if note_id:
        source = (await lookup(note_id)).source
        if source.kind != "voice" or not source.note_id:
            raise HTTPException(422, "Select a voice note ID.")
        return source
    if file:
        header = await file.read(1024)
        await file.seek(0)
        if b"%PDF-" in header or (file.filename or "").lower().endswith(".pdf"):
            return await extract_pdf(file)
        api_key("Adaption")
        note = await upload_note(file, client, "transliterate", False)
        return (await lookup(note.note_id)).source
    return Source(kind="manual", passages=passages_for(text))


@router.post("/contracts/create")
async def create_agreement(
    client: Client,
    file: Annotated[UploadFile | None, File(description="PDF or voice note")] = None,
    text: Annotated[SourceText | None, Form(description="Typed specifications")] = None,
    note_id: Annotated[str | None, Form(description="Reuse the note_id from analyze or transcribe")] = None,
) -> Agreement:
    """Supply exactly one of file, text or note_id. Reusing a note reopens its agreement."""
    return await draft(client, await _resolve_source(client, file, text, note_id))


class AgreementSummary(BaseModel):
    id: str
    status: str
    version: int
    latest_version: int
    approved_version: int | None = None
    source_kind: str
    preview: str
    term_count: int
    updated_at: str | None = None


def _summarize_agreement(
    agreement: Agreement,
    source: Source,
    latest_version: int | None = None,
    approved_version: int | None = None,
    updated_at: datetime | str | None = None,
) -> AgreementSummary:
    preview = (
        agreement.terms[0].text
        if agreement.terms
        else (source.passages[0].text if source.passages else "Empty agreement")
    )
    iso_updated = updated_at.isoformat() if isinstance(updated_at, datetime) else updated_at
    return AgreementSummary(
        id=agreement.id,
        status=agreement.status,
        version=agreement.version,
        latest_version=latest_version or agreement.version,
        approved_version=approved_version,
        source_kind=source.kind,
        preview=preview,
        term_count=len(agreement.terms),
        updated_at=iso_updated,
    )


@router.get("/contracts")
async def list_agreements(
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> list[AgreementSummary]:
    """List saved agreements ordered by most recently updated."""
    if db.db_enabled():
        rows = await asyncio.to_thread(db.list_agreements, limit)
        return [
            _summarize_agreement(
                agreement=Agreement.model_validate(row["agreement_json"]),
                source=Source.model_validate(row["source_json"]),
                latest_version=row["latest_version"],
                approved_version=row["approved_version"],
                updated_at=row["updated_at"],
            )
            for row in rows
        ]
    summaries: list[AgreementSummary] = []
    for record in reversed(list(records.values())):
        if record.agreement is None:
            continue
        versions, _, latest_approved, _ = resolve_versions(
            record.agreement, record.versions, record.approvals, record.comparison,
        )
        summaries.append(
            _summarize_agreement(
                agreement=record.agreement,
                source=record.source,
                latest_version=max((v.version for v in versions), default=record.agreement.version),
                approved_version=latest_approved,
            )
        )
        if len(summaries) >= limit:
            break
    return summaries


@router.get("/contracts/{agreement_id}")
async def get_agreement(agreement_id: str) -> Agreement:
    agreement = (await lookup(agreement_id)).agreement
    if agreement is None:
        raise HTTPException(404, "Create a draft for this recording first.")
    return agreement


@router.delete("/contracts/{agreement_id}", status_code=204)
async def delete_agreement(agreement_id: str) -> Response:
    """Delete a saved agreement and its version, approval, and share history."""
    deleted = False
    audio_key: str | None = None
    if db.db_enabled():
        row = await asyncio.to_thread(db.delete_agreement, agreement_id)
        if row is not None:
            deleted = True
            audio_key = row.get("audio_key")
    cached = records.get(agreement_id)
    if cached is not None and cached.agreement is not None:
        records.pop(agreement_id, None)
        deleted = True
        audio_key = audio_key or cached.audio_key
    if not deleted:
        raise HTTPException(404, "Agreement not found.")
    if audio_key and storage.storage_enabled():
        try:
            await asyncio.to_thread(storage.delete_object, audio_key)
        except Exception:
            pass
    return Response(status_code=204)


@router.patch("/contracts/{agreement_id}")
async def edit_agreement(agreement_id: str, body: Review) -> Agreement:
    """Send the current revision. Upsert terms by ID, omit ID to add, or list IDs to remove."""
    record = await lookup(agreement_id)
    current = record.agreement
    if current is None:
        raise HTTPException(404, "Create a draft for this recording first.")
    updated, next_id = apply_review(current, body, record.next_id)
    await save(agreement_id, replace(record, agreement=updated, next_id=next_id))
    return updated


@router.post("/contracts/{agreement_id}/confirm")
async def confirm_baseline(agreement_id: str, body: Confirmation) -> Agreement:
    """Freeze the reviewed V1 for comparison. Client approval is separate."""
    record = await lookup(agreement_id)
    current = record.agreement
    if current is None:
        raise HTTPException(404, "Create a draft for this recording first.")
    if current.revision != body.revision:
        raise HTTPException(409, "The draft changed. Review the current revision first.")
    if not current.terms:
        raise HTTPException(422, "Include at least one agreement term before confirming.")
    if current.status == "confirmed":
        return current
    confirmed = current.model_copy(update={"status": "confirmed"})
    versions = list(record.versions)
    if not any(v.get("version") == 1 for v in versions):
        versions.append({
            "version": 1,
            "status": "confirmed",
            "snapshot_json": confirmed.model_dump(mode="json"),
        })
    updated_record = replace(record, agreement=confirmed, versions=versions)
    if db.db_enabled():
        await asyncio.to_thread(
            db.confirm_record,
            key=agreement_id,
            source_json=updated_record.source.model_dump(mode="json"),
            audio_key=updated_record.audio_key,
            agreement_json=confirmed.model_dump(mode="json"),
            next_id=updated_record.next_id,
            comparison_json=updated_record.comparison.model_dump(mode="json") if updated_record.comparison else None,
        )
    _cache_record(agreement_id, updated_record)
    return confirmed


async def _versions_and_approvals(
    agreement_id: str, record: Record
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    if db.db_enabled():
        versions = await asyncio.to_thread(db.list_versions, agreement_id)
        approvals = await asyncio.to_thread(db.list_approvals, agreement_id)
        return versions, approvals
    return list(record.versions), list(record.approvals)


@router.post("/contracts/{agreement_id}/compare")
async def compare_note(
    agreement_id: str,
    client: Client,
    file: Annotated[UploadFile | None, File(description="A later voice note or contract PDF")] = None,
    text: Annotated[SourceText | None, Form(description="Typed update specifications")] = None,
    note_id: Annotated[str | None, Form(description="Existing transcribed voice note")] = None,
    replace_revision: Annotated[int | None, Form(ge=1, description="Current diff revision to replace")] = None,
) -> Comparison:
    """Compare a new voice note, contract PDF, typed update, or saved note with the active baseline."""
    record = await lookup(agreement_id)
    if record.agreement is None:
        raise HTTPException(404, "Create a draft for this recording first.")
    raw_versions, _ = await _versions_and_approvals(agreement_id, record)
    baseline = active_baseline(record.agreement, raw_versions)
    if baseline is None:
        raise HTTPException(409, "Confirm V1 before comparing a new update.")
    if sum(bool(value) for value in (file, text, note_id)) != 1:
        raise HTTPException(422, "Choose one file, typed specifications or an existing note ID.")
    if note_id and note_id == record.agreement.source.note_id:
        raise HTTPException(422, "Choose a different voice note ID than the baseline recording.")

    previous = record.comparison
    active_previous = previous if (previous and previous.base_version == baseline.version) else None
    if active_previous and note_id and active_previous.note.note_id == note_id:
        return active_previous
    if active_previous and replace_revision != active_previous.revision:
        raise HTTPException(409, "To replace the current comparison, supply its revision in replace_revision.")
    if file and agreement_id in records:
        # Keep the active baseline when saving a new voice upload into a full workspace.
        records[agreement_id] = records.pop(agreement_id)
    source = await _resolve_source(client, file, text, note_id)
    source_note_id = source.note_id
    try:
        findings = await interpret(client, baseline, source)
    except HTTPException as error:
        # Reuse a voice transcript on retry, including when a provider times out.
        detail = {"message": error.detail, "note_id": source_note_id} if source_note_id else error.detail
        raise HTTPException(error.status_code, detail) from error

    # Only publish if the sources and current review survived both provider calls.
    if source_note_id:
        await lookup(source_note_id)
    latest_record = await lookup(agreement_id)
    latest_versions, _ = await _versions_and_approvals(agreement_id, latest_record)
    latest_baseline = active_baseline(latest_record.agreement, latest_versions)
    if latest_baseline is None or latest_baseline.version != baseline.version:
        msg = "A newer version was approved. Reload before retrying."
        raise HTTPException(409, {"message": msg, "note_id": source_note_id} if source_note_id else msg)
    current = latest_record.comparison
    active_current = current if (current and current.base_version == baseline.version) else None
    changed = (active_current is None) != (active_previous is None) or (
        active_current is not None and active_previous is not None and active_current.revision != active_previous.revision
    )
    if changed:
        if active_current and source_note_id and active_current.note.note_id == source_note_id:
            return active_current
        msg = "Comparison changed. Reload before retrying."
        raise HTTPException(409, {"message": msg, "note_id": source_note_id} if source_note_id else msg)

    revision = active_previous.revision + 1 if active_previous else 1
    next_num = max(
        latest_record.next_id,
        max_term_number(latest_record.agreement, latest_versions, active_previous) + 1,
    )
    diff = compare(baseline, source, findings, next_num, revision)
    # Keep any linked voice recording at least as recent as its comparison.
    noted_ids = list(latest_record.compared_note_ids)
    if source_note_id:
        if source_note_id in records:
            records[source_note_id] = records.pop(source_note_id)
        if source_note_id not in noted_ids:
            noted_ids.append(source_note_id)
    next_id = next_num + sum(row.operation == "add" for row in diff.rows)
    updated_record = replace(latest_record, next_id=next_id, comparison=diff, compared_note_ids=noted_ids)
    if db.db_enabled():
        await asyncio.to_thread(
            db.save_comparison,
            key=agreement_id,
            source_json=updated_record.source.model_dump(mode="json"),
            audio_key=updated_record.audio_key,
            agreement_json=updated_record.agreement.model_dump(mode="json") if updated_record.agreement else None,
            next_id=updated_record.next_id,
            comparison_json=diff.model_dump(mode="json"),
            note_id=source_note_id,
        )
    _cache_record(agreement_id, updated_record)
    return diff


@router.get("/contracts/{agreement_id}/diff")
async def get_diff(agreement_id: str) -> Comparison:
    diff = (await lookup(agreement_id)).comparison
    if diff is None:
        raise HTTPException(404, "Compare a voice note first.")
    return diff


@router.patch("/contracts/{agreement_id}/diff")
async def review_diff(agreement_id: str, body: DiffReview) -> Comparison:
    """Accept, edit or dismiss proposals together. An edit also accepts the revised text."""
    record = await lookup(agreement_id)
    if record.comparison is None:
        raise HTTPException(404, "Compare a voice note first.")
    raw_versions, _ = await _versions_and_approvals(agreement_id, record)
    if any(
        int(v.get("version") or 0) >= record.comparison.base_version + 1 and v.get("status") == "approved"
        for v in raw_versions
    ):
        raise HTTPException(409, "This comparison was already approved. Compare a new voice note against the latest version.")
    updated = review_changes(record.comparison, body)
    await save(agreement_id, replace(record, comparison=updated))
    return updated


@router.get("/contracts/{agreement_id}/draft")
async def get_proposed_agreement(agreement_id: str) -> ProposedAgreement:
    """Preview the active proposed draft. Pending changes appear unless they reverse an exclusion."""
    record = await lookup(agreement_id)
    if record.comparison is None:
        raise HTTPException(404, "Compare a voice note first.")
    raw_versions, _ = await _versions_and_approvals(agreement_id, record)
    if any(
        int(v.get("version") or 0) >= record.comparison.base_version + 1 and v.get("status") == "approved"
        for v in raw_versions
    ):
        raise HTTPException(409, "No unapproved draft exists. View the approved version or compare a new voice note.")
    return proposed_version(record.comparison)


def _draft_descriptor(
    record: Record,
    raw_versions: list[dict[str, Any]],
    target_version: int,
) -> tuple[int, str, Source, list[Term]]:
    """Resolve (revision, draft_key, source, terms) for a version being shared or approved."""
    agreement = record.agreement
    assert agreement is not None
    if target_version == 1:
        return (
            agreement.revision,
            draft_key_for(1, agreement.revision),
            agreement.source,
            list(agreement.terms),
        )
    comp = record.comparison
    if comp is not None and comp.base_version + 1 == target_version:
        proposed = proposed_version(comp)
        terms = [
            Term(id=t.id, kind=t.kind, text=t.text, source_ids=t.source_ids, edited=t.edited)
            for t in proposed.terms
        ]
        return (
            proposed.revision,
            draft_key_for(
                target_version,
                comp.revision,
                base_version=comp.base_version,
                note_id=comp.note.note_id,
            ),
            comp.note,
            terms,
        )
    for row in raw_versions:
        snap = row.get("snapshot_json") or {}
        if int(row.get("version") or 0) == target_version:
            rev = int(snap.get("revision") or 1)
            dk = str(snap.get("draft_key") or f"approved:v{target_version}")
            src = Source.model_validate(snap["source"]) if snap.get("source") else agreement.source
            terms = [Term.model_validate(t) for t in snap.get("terms", [])]
            return rev, dk, src, terms
    raise HTTPException(404, f"Version {target_version} not found.")


async def _approve_displayed(
    agreement_id: str,
    target_version: int,
    expected_revision: int,
    decision: str = "approved",
    channel: str = "direct",
    expected_draft_key: str | None = None,
) -> AgreementVersion:
    record = await lookup(agreement_id)
    if record.agreement is None:
        raise HTTPException(404, "Create a draft for this recording first.")

    raw_versions, raw_approvals = await _versions_and_approvals(agreement_id, record)
    approved_rows = [row for row in raw_versions if row.get("status") == "approved"]
    latest_approved = max((int(row.get("version") or 0) for row in approved_rows), default=0)

    # Check idempotency if this exact draft/version is already the latest approved version.
    for row in approved_rows:
        snap = row.get("snapshot_json") or {}
        existing_dk = snap.get("draft_key")
        if int(row.get("version") or 0) == target_version and (
            (expected_draft_key is not None and existing_dk == expected_draft_key)
            or (expected_draft_key is None and int(snap.get("revision") or 1) == expected_revision)
        ):
            if target_version < latest_approved:
                raise HTTPException(409, "An older draft cannot overwrite a newer approval.")
            matching_apr = next((a for a in raw_approvals if int(a["version"]) == target_version), None)
            if matching_apr is None:
                matching_apr = {"version": target_version, "decision": decision, "channel": channel}
            prior_views, _, _, _ = resolve_versions(
                record.agreement, raw_versions, raw_approvals, record.comparison,
            )
            return attach_changes_for_view(
                build_version_view(
                    agreement_id=agreement_id,
                    version=target_version,
                    revision=int(snap.get("revision") or expected_revision),
                    status="approved",
                    terms=snap.get("terms", []),
                    approval=build_approval_info(matching_apr),
                    created_at=row.get("created_at"),
                ),
                prior_views,
            )

    if target_version <= latest_approved:
        raise HTTPException(409, "An older draft cannot overwrite a newer approval.")

    live_revision, draft_key, snap_source, snap_terms = _draft_descriptor(record, raw_versions, target_version)
    if live_revision != expected_revision or (
        expected_draft_key is not None and draft_key != expected_draft_key
    ):
        raise HTTPException(409, "The draft changed. Reload the latest version before approving.")
    if not snap_terms:
        raise HTTPException(422, "Include at least one agreement term before approving.")

    snapshot_json = {
        "id": agreement_id,
        "version": target_version,
        "revision": live_revision,
        "status": "approved",
        "draft_key": draft_key,
        "source": snap_source.model_dump(mode="json"),
        "terms": [t.model_dump(mode="json") for t in snap_terms],
        "outside_agreement": [],
    }

    if db.db_enabled():
        try:
            saved_ver, saved_apr = await asyncio.to_thread(
                db.approve_version,
                agreement_id,
                target_version,
                expected_revision,
                draft_key,
                snapshot_json,
                decision,
                channel,
            )
        except db.ConflictError as exc:
            raise HTTPException(409, str(exc)) from exc
        except LookupError as exc:
            raise HTTPException(404, str(exc)) from exc

        if target_version == 1 and record.agreement.status == "draft":
            _cache_record(
                agreement_id,
                replace(record, agreement=record.agreement.model_copy(update={"status": "confirmed"})),
            )
        prior_views, _, _, _ = resolve_versions(
            record.agreement, raw_versions, raw_approvals, record.comparison,
        )
        snap = saved_ver.get("snapshot_json") or snapshot_json
        return attach_changes_for_view(
            build_version_view(
                agreement_id=agreement_id,
                version=int(saved_ver["version"]),
                revision=int(snap.get("revision") or expected_revision),
                status="approved",
                terms=snap.get("terms", []),
                approval=build_approval_info(saved_apr),
                created_at=saved_ver.get("created_at"),
            ),
            prior_views,
        )

    # In-memory fallback mirroring the exact Postgres transaction guarantees.
    now_iso = datetime.now(timezone.utc).isoformat()
    versions = [dict(v) for v in record.versions]
    approvals = [dict(a) for a in record.approvals]
    replaced = False
    for idx, row in enumerate(versions):
        if int(row.get("version") or 0) == target_version:
            versions[idx] = {
                "version": target_version,
                "status": "approved",
                "snapshot_json": snapshot_json,
                "created_at": row.get("created_at") or now_iso,
            }
            replaced = True
            break
    if not replaced:
        versions.append({
            "version": target_version,
            "status": "approved",
            "snapshot_json": snapshot_json,
            "created_at": now_iso,
        })
    apr_row = {
        "id": len(approvals) + 1,
        "version": target_version,
        "decision": decision,
        "channel": channel,
        "draft_key": draft_key,
        "recorded_at": now_iso,
    }
    approvals.append(apr_row)
    updated_agr = record.agreement
    if target_version == 1 and updated_agr.status == "draft":
        updated_agr = updated_agr.model_copy(update={"status": "confirmed"})
    _cache_record(
        agreement_id,
        replace(record, agreement=updated_agr, versions=versions, approvals=approvals),
    )
    resolved_views, _, _, _ = resolve_versions(updated_agr, versions, approvals, record.comparison)
    return attach_changes_for_view(
        build_version_view(
            agreement_id=agreement_id,
            version=target_version,
            revision=live_revision,
            status="approved",
            terms=snap_terms,
            approval=build_approval_info(apr_row),
            created_at=now_iso,
        ),
        resolved_views,
    )


async def _resolve_version_view(
    agreement_id: str,
    version: int | None = None,
) -> tuple[Record, AgreementVersion, list[AgreementVersion], int | None]:
    record = await lookup(agreement_id)
    if record.agreement is None:
        raise HTTPException(404, "Create a draft for this recording first.")
    raw_versions, raw_approvals = await _versions_and_approvals(agreement_id, record)
    versions, _approvals, _baseline, latest_approved = resolve_versions(
        record.agreement, raw_versions, raw_approvals, record.comparison,
    )
    if version is None:
        return record, versions[-1], versions, latest_approved
    for item in versions:
        if item.version == version:
            return record, item, versions, latest_approved
    raise HTTPException(404, f"Version {version} not found.")


def _pdf_response(agreement_id: str, view: AgreementVersion, data: bytes) -> Response:
    filename = f"ScopeDiff-{agreement_id}-v{view.version}-{view.status}.pdf"
    return Response(
        data,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/contracts/{agreement_id}/versions", tags=["Versions & Sharing"])
async def list_contract_versions(agreement_id: str) -> VersionHistory:
    """List all versions (draft, confirmed baseline, and approved) plus approval records."""
    record = await lookup(agreement_id)
    if record.agreement is None:
        raise HTTPException(404, "Create a draft for this recording first.")
    raw_versions, raw_approvals = await _versions_and_approvals(agreement_id, record)
    versions, approvals, current_baseline, latest_approved = resolve_versions(
        record.agreement, raw_versions, raw_approvals, record.comparison,
    )
    sources = resolve_version_sources(
        record.agreement, raw_versions, record.comparison, versions,
    )
    return VersionHistory(
        agreement_id=agreement_id,
        current_baseline_version=current_baseline,
        latest_approved_version=latest_approved,
        versions=versions,
        approvals=approvals,
        sources=sources,
    )


@router.get("/contracts/{agreement_id}/versions/{version}", tags=["Versions & Sharing"])
async def get_contract_version(agreement_id: str, version: int) -> AgreementVersion:
    """Inspect a specific sanitized version without private audio or outside chatter."""
    if version < 1:
        raise HTTPException(422, "Version must be >= 1.")
    _, view, _, _ = await _resolve_version_view(agreement_id, version)
    return view


@router.post("/contracts/{agreement_id}/approve", tags=["Versions & Sharing"])
async def approve_contract(agreement_id: str, body: ApprovalRequest) -> AgreementVersion:
    """Approve the displayed draft with one action, creating an immutable approved version."""
    return await _approve_displayed(
        agreement_id=agreement_id,
        target_version=body.version,
        expected_revision=body.revision,
        decision=body.decision,
        channel="direct",
    )


@router.get(
    "/contracts/{agreement_id}/pdf",
    response_class=Response,
    responses={200: {"content": {"application/pdf": {"schema": {"type": "string", "format": "binary"}}}}},
    tags=["Versions & Sharing"],
)
async def download_contract_pdf(
    agreement_id: str,
    version: Annotated[int | None, Query(ge=1, description="Optional specific version to download")] = None,
):
    """Download a clearly labeled agreement PDF. Never counts as approval."""
    _, view, _, _ = await _resolve_version_view(agreement_id, version)
    pdf_bytes = await render_agreement_pdf(view)
    return _pdf_response(agreement_id, view, pdf_bytes)


@router.post("/contracts/{agreement_id}/share", tags=["Versions & Sharing"])
async def create_share_link(
    agreement_id: str,
    body: ShareRequest | None = None,
) -> ShareLinkResponse:
    """Create a shareable link pinned to a specific version or the active draft."""
    requested_version = body.version if body else None
    record, view, _, _ = await _resolve_version_view(agreement_id, requested_version)
    raw_versions, _ = await _versions_and_approvals(agreement_id, record)

    if view.status == "approved":
        snap_row = next(
            (r for r in raw_versions if int(r.get("version") or 0) == view.version and r.get("status") == "approved"),
            None,
        )
        draft_key = str((snap_row or {}).get("snapshot_json", {}).get("draft_key") or f"approved:v{view.version}")
    else:
        _, draft_key, _, _ = _draft_descriptor(record, raw_versions, view.version)

    token = token_urlsafe(20)
    snapshot = view.model_dump(mode="json")
    if db.db_enabled():
        await asyncio.to_thread(
            db.save_share_link,
            token,
            agreement_id,
            view.version,
            view.revision,
            view.status,
            draft_key,
            snapshot,
        )
    else:
        links = dict(record.share_links)
        links[token] = {
            "token": token,
            "agreement_id": agreement_id,
            "version": view.version,
            "revision": view.revision,
            "status": view.status,
            "draft_key": draft_key,
            "snapshot_json": snapshot,
        }
        _cache_record(agreement_id, replace(record, share_links=links))

    return ShareLinkResponse(
        token=token,
        share_url=f"/api/share/{token}",
        pdf_url=f"/api/share/{token}/pdf",
        approve_url=f"/api/share/{token}/approve",
        superseded=False,
        version_view=view,
    )


async def _load_share_link(token: str) -> tuple[dict[str, Any], ShareLinkResponse]:
    if db.db_enabled():
        link = await asyncio.to_thread(db.get_share_link, token)
    else:
        link = None
        for rec in records.values():
            if token in rec.share_links:
                link = rec.share_links[token]
                break
    if link is None:
        raise HTTPException(404, "Share link not found or expired.")

    agreement_id = link["agreement_id"]
    pinned = AgreementVersion.model_validate(link["snapshot_json"])
    record = await lookup(agreement_id)
    assert record.agreement is not None
    raw_versions, raw_approvals = await _versions_and_approvals(agreement_id, record)
    versions, _, _, latest_approved = resolve_versions(
        record.agreement, raw_versions, raw_approvals, record.comparison,
    )

    display_view = pinned
    superseded = bool(latest_approved and latest_approved > pinned.version)

    if pinned.status == "draft":
        approved_match = next(
            (
                r for r in raw_versions
                if r.get("status") == "approved"
                and (r.get("snapshot_json") or {}).get("draft_key") == link["draft_key"]
            ),
            None,
        )
        if approved_match is not None:
            matched_ver = next((v for v in versions if v.version == int(approved_match["version"])), None)
            if matched_ver is not None:
                display_view = matched_ver
        else:
            try:
                _, current_dk, _, _ = _draft_descriptor(record, raw_versions, pinned.version)
                if current_dk != link["draft_key"] or (latest_approved and latest_approved >= pinned.version):
                    superseded = True
            except HTTPException:
                superseded = True

    if display_view.changes is None:
        attach_changes_for_view(display_view, versions)

    return link, ShareLinkResponse(
        token=token,
        share_url=f"/api/share/{token}",
        pdf_url=f"/api/share/{token}/pdf",
        approve_url=f"/api/share/{token}/approve",
        superseded=superseded,
        version_view=display_view,
    )


@router.get("/share/{token}", tags=["Versions & Sharing"])
async def view_shared_version(token: str) -> ShareLinkResponse:
    """View a shared agreement version. Never counts as approval."""
    _, response = await _load_share_link(token)
    return response


@router.get(
    "/share/{token}/pdf",
    response_class=Response,
    responses={200: {"content": {"application/pdf": {"schema": {"type": "string", "format": "binary"}}}}},
    tags=["Versions & Sharing"],
)
async def download_shared_pdf(token: str):
    """Download the PDF for a shared version link. Never counts as approval."""
    _, response = await _load_share_link(token)
    pdf_bytes = await render_agreement_pdf(response.version_view)
    return _pdf_response(response.version_view.agreement_id, response.version_view, pdf_bytes)


@router.post("/share/{token}/approve", tags=["Versions & Sharing"])
async def approve_shared_version(token: str) -> AgreementVersion:
    """Approve the shared draft with one action, recording version, timestamp, and link channel."""
    link, _ = await _load_share_link(token)
    return await _approve_displayed(
        agreement_id=link["agreement_id"],
        target_version=int(link["version"]),
        expected_revision=int(link["revision"]),
        decision="approved",
        channel="link",
        expected_draft_key=str(link["draft_key"]),
    )


@router.post("/notes/{note_id}/ask", tags=["Ask AI"])
async def ask_note(note_id: str, body: AskQuestion, client: Client) -> AskResponse:
    """Ask a question about a standalone voice note without an agreement."""
    record = await lookup(note_id)
    return await answer_conversation(client, record.source, body.question)


@router.post("/contracts/{agreement_id}/ask", tags=["Ask AI"])
async def ask_agreement(agreement_id: str, body: AskQuestion, client: Client) -> AskResponse:
    """Ask a question across the agreement's sources, versions, comparisons, and approval history."""
    record = await lookup(agreement_id)
    if record.agreement is None:
        raise HTTPException(404, "Create a draft for this recording first.")

    if db.db_enabled():
        versions = await asyncio.to_thread(db.list_versions, agreement_id)
        approvals = await asyncio.to_thread(db.list_approvals, agreement_id)
        linked_note_ids = await asyncio.to_thread(db.list_agreement_notes, agreement_id)
    else:
        versions = list(record.versions)
        approvals = list(record.approvals)
        linked_note_ids = list(record.compared_note_ids)

    extra_sources: list[Source] = []
    for nid in linked_note_ids:
        try:
            extra_sources.append((await lookup(nid)).source)
        except HTTPException as exc:
            if exc.status_code != 404:
                raise

    proposed = proposed_version(record.comparison) if record.comparison else None
    return await answer_agreement(
        client=client,
        agreement=record.agreement,
        sources=extra_sources,
        versions=versions,
        approvals=approvals,
        question=body.question,
        comparison=record.comparison,
        proposed=proposed,
    )
