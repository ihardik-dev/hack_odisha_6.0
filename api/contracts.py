"""Single-process hackathon workspace with Neon PostgreSQL & Object Storage persistence."""

import asyncio
from dataclasses import dataclass, field, replace
from secrets import token_urlsafe
from typing import Annotated

from fastapi import APIRouter, File, Form, HTTPException, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field

from . import db, storage
from .agreements import (
    Agreement, Review, Source, SourceText, apply_review, extract_terms, passages_for,
    split_terms, voice_source,
)
from .audio import normalize
from .comparison import (
    Comparison, DiffReview, ProposedAgreement, compare, interpret, proposed_version, review_changes,
)
from .pdf import extract_pdf
from .providers import Client, api_key
from .qa import AskQuestion, AskResponse, answer_agreement, answer_conversation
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


@router.post("/contracts/create")
async def create_agreement(
    client: Client,
    file: Annotated[UploadFile | None, File(description="PDF or voice note")] = None,
    text: Annotated[SourceText | None, Form(description="Typed specifications")] = None,
    note_id: Annotated[str | None, Form(description="Reuse the note_id from analyze or transcribe")] = None,
) -> Agreement:
    """Supply exactly one of file, text or note_id. Reusing a note reopens its agreement."""
    if sum(bool(value) for value in (file, text, note_id)) != 1:
        raise HTTPException(422, "Choose one file, typed specifications or an existing note ID.")
    if note_id:
        source = (await lookup(note_id)).source
        if not source.note_id:
            raise HTTPException(422, "Select a voice note ID.")
    elif file:
        header = await file.read(1024)
        await file.seek(0)
        if b"%PDF-" in header or (file.filename or "").lower().endswith(".pdf"):
            source = await extract_pdf(file)
        else:
            api_key("Adaption")
            note = await upload_note(file, client, "transliterate", False)
            source = (await lookup(note.note_id)).source
    else:
        source = Source(kind="manual", passages=passages_for(text))
    return await draft(client, source)


@router.get("/contracts/{agreement_id}")
async def get_agreement(agreement_id: str) -> Agreement:
    agreement = (await lookup(agreement_id)).agreement
    if agreement is None:
        raise HTTPException(404, "Create a draft for this recording first.")
    return agreement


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


@router.post("/contracts/{agreement_id}/compare")
async def compare_note(
    agreement_id: str,
    client: Client,
    file: Annotated[UploadFile | None, File(description="A later voice note")] = None,
    note_id: Annotated[str | None, Form(description="Existing transcribed voice note")] = None,
    replace_revision: Annotated[int | None, Form(ge=1, description="Current diff revision to replace")] = None,
) -> Comparison:
    """Compare one new recording or saved note with confirmed V1. Reusing the note retains reviews."""
    baseline = await get_agreement(agreement_id)
    if baseline.status != "confirmed":
        raise HTTPException(409, "Confirm V1 before comparing a new recording.")
    if bool(file) == bool(note_id) or (note_id and note_id == baseline.source.note_id):
        raise HTTPException(422, "Choose one new recording or a different voice note ID.")
    record = await lookup(agreement_id)
    previous = record.comparison
    if previous and previous.note.note_id == note_id:
        return previous
    if previous and replace_revision != previous.revision:
        raise HTTPException(409, "To replace the current comparison, supply its revision in replace_revision.")
    if file:
        api_key("Adaption")
        # Keep the active baseline when saving the upload into a full workspace.
        if agreement_id in records:
            records[agreement_id] = records.pop(agreement_id)
        note = await upload_note(file, client, "transliterate", False)
        note_id = note.note_id
    source = (await lookup(note_id)).source
    if source.kind != "voice":
        raise HTTPException(422, "Choose a transcribed voice note.")
    try:
        findings = await interpret(client, baseline, source)
    except HTTPException as error:
        # Reuse the transcript on retry, including when a provider times out.
        raise HTTPException(error.status_code, {"message": error.detail, "note_id": note_id}) from error

    # Only publish if the sources and current review survived both provider calls.
    await lookup(note_id)
    latest_record = await lookup(agreement_id)
    current = latest_record.comparison
    changed = (current is None) != (previous is None) or (
        current is not None and previous is not None and current.revision != previous.revision
    )
    if changed:
        if current and current.note.note_id == note_id:
            return current
        raise HTTPException(409, {"message": "Comparison changed. Reload before retrying.", "note_id": note_id})
    revision = previous.revision + 1 if previous else 1
    diff = compare(baseline, source, findings, latest_record.next_id, revision)
    # Keep the linked recording at least as recent as its comparison.
    if note_id in records:
        records[note_id] = records.pop(note_id)
    next_id = latest_record.next_id + sum(row.operation == "add" for row in diff.rows)
    noted_ids = list(latest_record.compared_note_ids)
    if note_id not in noted_ids:
        noted_ids.append(note_id)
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
            note_id=note_id,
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
    updated = review_changes(record.comparison, body)
    await save(agreement_id, replace(record, comparison=updated))
    return updated


@router.get("/contracts/{agreement_id}/draft")
async def get_proposed_agreement(agreement_id: str) -> ProposedAgreement:
    """Preview V2. Pending changes appear unless they reverse an exclusion."""
    return proposed_version(await get_diff(agreement_id))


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
