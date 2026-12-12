"""Version history, sanitized share snapshots, and client approval helpers."""

from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from .agreements import Agreement, Source, Term
from .comparison import Comparison, proposed_version


class SharedTerm(BaseModel):
    """Agreement clause exposed on shared links and exported PDFs (no private source IDs)."""

    id: str
    kind: Literal["included", "excluded", "financial", "deadline", "condition"]
    text: str
    edited: bool = False


class ApprovalInfo(BaseModel):
    version: int
    decision: str
    channel: Literal["direct", "link"] = "direct"
    recorded_at: str | None = None
    verification_note: str


class VersionDiffRow(BaseModel):
    id: str
    operation: Literal["add", "modify", "remove", "unchanged"]
    before: SharedTerm | None = None
    after: SharedTerm | None = None


class VersionChanges(BaseModel):
    previous_version: int | None = None
    added_count: int = 0
    modified_count: int = 0
    removed_count: int = 0
    unchanged_count: int = 0
    rows: list[VersionDiffRow] = Field(default_factory=list)


class AgreementVersion(BaseModel):
    agreement_id: str
    version: int
    revision: int
    status: Literal["draft", "confirmed", "approved"]
    label: str
    terms: list[SharedTerm]
    approval: ApprovalInfo | None = None
    created_at: str | None = None
    changes: VersionChanges | None = None


class VersionSourceInfo(BaseModel):
    """Workspace-only provenance for a version/draft (excluded from shared client views & PDFs)."""

    version: int
    source: Source
    term_source_ids: dict[str, list[int]] = Field(default_factory=dict)


class VersionHistory(BaseModel):
    agreement_id: str
    current_baseline_version: int | None
    latest_approved_version: int | None
    versions: list[AgreementVersion]
    approvals: list[ApprovalInfo]
    sources: dict[int, VersionSourceInfo] = Field(default_factory=dict)


class ApprovalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int = Field(ge=1)
    revision: int = Field(ge=1)
    decision: Literal["approved"] = "approved"


class ShareRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    version: int | None = Field(default=None, ge=1)


class ShareLinkResponse(BaseModel):
    token: str
    share_url: str
    pdf_url: str
    approve_url: str
    superseded: bool = False
    version_view: AgreementVersion


@dataclass
class ComparisonBaseline:
    """Version-agnostic baseline passed to comparison.interpret() and comparison.compare()."""

    id: str
    version: int
    terms: list[Term]


def format_timestamp(value: Any) -> str | None:
    if value is None:
        return None
    return value.isoformat() if hasattr(value, "isoformat") else str(value)


def verification_note_for(channel: str) -> str:
    if channel == "link":
        return "Approved via share link without login; link clicker identity is not verified."
    return "Recorded without login; approver identity is not verified."


def status_label(version: int, status: Literal["draft", "confirmed", "approved"]) -> str:
    if status == "approved":
        return f"V{version} Approved"
    if status == "confirmed":
        return f"V{version} Confirmed Baseline (Not Client Approved)"
    return f"V{version} Draft (Not Approved)"


def sanitize_terms(terms: list[Term | dict[str, Any]]) -> list[SharedTerm]:
    """Strip outside-agreement items and internal source_ids from shared/PDF terms."""
    cleaned: list[SharedTerm] = []
    for raw in terms:
        term = raw if isinstance(raw, Term) else Term.model_validate(raw)
        if term.kind == "outside":
            continue
        cleaned.append(SharedTerm(id=term.id, kind=term.kind, text=term.text, edited=term.edited))
    return cleaned


def draft_key_for(
    version: int,
    revision: int,
    *,
    base_version: int | None = None,
    note_id: str | None = None,
) -> str:
    if base_version is not None:
        return f"v{version}:base{base_version}:diff{revision}:{note_id or ''}"
    return f"v{version}:rev{revision}"


def build_approval_info(row: dict[str, Any]) -> ApprovalInfo:
    channel: Literal["direct", "link"] = "link" if row.get("channel") == "link" else "direct"
    return ApprovalInfo(
        version=int(row["version"]),
        decision=str(row["decision"]),
        channel=channel,
        recorded_at=format_timestamp(row.get("recorded_at")),
        verification_note=verification_note_for(channel),
    )


def diff_version_terms(
    previous_terms: list[SharedTerm],
    current_terms: list[SharedTerm],
    previous_version: int | None,
) -> VersionChanges:
    """Compute a deterministic clause-level diff between two sanitized snapshots."""
    prev_by_id = {term.id: term for term in previous_terms}
    curr_by_id = {term.id: term for term in current_terms}
    rows: list[VersionDiffRow] = []
    added = modified = removed = unchanged = 0

    for term in current_terms:
        prev = prev_by_id.get(term.id)
        if prev is None:
            rows.append(VersionDiffRow(id=term.id, operation="add", after=term))
            added += 1
        elif prev.kind != term.kind or prev.text != term.text:
            rows.append(VersionDiffRow(id=term.id, operation="modify", before=prev, after=term))
            modified += 1
        else:
            rows.append(VersionDiffRow(id=term.id, operation="unchanged", before=prev, after=term))
            unchanged += 1

    for prev in previous_terms:
        if prev.id not in curr_by_id:
            rows.append(VersionDiffRow(id=prev.id, operation="remove", before=prev))
            removed += 1

    return VersionChanges(
        previous_version=previous_version,
        added_count=added,
        modified_count=modified,
        removed_count=removed,
        unchanged_count=unchanged,
        rows=rows,
    )


def attach_changes_for_view(
    view: AgreementVersion,
    versions: list[AgreementVersion],
) -> AgreementVersion:
    """Attach commit diff against the nearest preceding version in sorted history."""
    prev = max(
        (candidate for candidate in versions if candidate.version < view.version),
        key=lambda candidate: candidate.version,
        default=None,
    )
    view.changes = diff_version_terms(
        prev.terms if prev is not None else [],
        view.terms,
        prev.version if prev is not None else None,
    )
    return view


def build_version_view(
    agreement_id: str,
    version: int,
    revision: int,
    status: Literal["draft", "confirmed", "approved"],
    terms: list[Term | dict[str, Any]],
    approval: ApprovalInfo | None = None,
    created_at: Any = None,
) -> AgreementVersion:
    return AgreementVersion(
        agreement_id=agreement_id,
        version=version,
        revision=revision,
        status=status,
        label=status_label(version, status),
        terms=sanitize_terms(terms),
        approval=approval,
        created_at=format_timestamp(created_at),
    )


def resolve_versions(
    agreement: Agreement,
    raw_versions: list[dict[str, Any]],
    raw_approvals: list[dict[str, Any]],
    comparison: Comparison | None,
) -> tuple[list[AgreementVersion], list[ApprovalInfo], int | None, int | None]:
    """Assemble ordered sanitized versions, approval records, and active baseline/approved version numbers."""
    approvals = [build_approval_info(a) for a in raw_approvals]
    approval_by_ver = {a.version: a for a in approvals}

    versions: list[AgreementVersion] = []
    recorded_versions: set[int] = set()
    latest_approved: int | None = None
    confirmed_baseline: int | None = None

    for row in raw_versions:
        snap = row.get("snapshot_json") or {}
        ver = int(row.get("version") or snap.get("version") or 1)
        status: Literal["draft", "confirmed", "approved"] = row.get("status") or snap.get("status") or "confirmed"
        rev = int(snap.get("revision") or 1)
        recorded_versions.add(ver)
        if status == "approved":
            latest_approved = max(latest_approved or 0, ver)
        elif status == "confirmed":
            confirmed_baseline = max(confirmed_baseline or 0, ver)
        versions.append(build_version_view(
            agreement_id=agreement.id,
            version=ver,
            revision=rev,
            status=status,
            terms=snap.get("terms", []),
            approval=approval_by_ver.get(ver) if status == "approved" else None,
            created_at=row.get("created_at"),
        ))

    if agreement.version not in recorded_versions:
        if agreement.status == "confirmed":
            confirmed_baseline = max(confirmed_baseline or 0, agreement.version)
        versions.append(build_version_view(
            agreement_id=agreement.id,
            version=agreement.version,
            revision=agreement.revision,
            status=agreement.status,
            terms=agreement.terms,
        ))

    # Pending draft from a comparison is displayed only when it targets a version not yet approved.
    if comparison is not None:
        proposed = proposed_version(comparison)
        if proposed.version not in recorded_versions:
            versions.append(build_version_view(
                agreement_id=agreement.id,
                version=proposed.version,
                revision=proposed.revision,
                status="draft",
                terms=proposed.terms,
            ))

    versions.sort(key=lambda item: item.version)
    for item in versions:
        attach_changes_for_view(item, versions)
    current_baseline = latest_approved or confirmed_baseline
    return versions, approvals, current_baseline, latest_approved


def resolve_version_sources(
    agreement: Agreement,
    raw_versions: list[dict[str, Any]],
    comparison: Comparison | None,
    versions: list[AgreementVersion],
) -> dict[int, VersionSourceInfo]:
    """Resolve source evidence and term->passage links per version for workspace inspection."""
    entries: dict[int, tuple[Source, list[Term]]] = {}

    for row in raw_versions:
        snap = row.get("snapshot_json") or {}
        ver = int(row.get("version") or snap.get("version") or 1)
        src = Source.model_validate(snap["source"]) if snap.get("source") else agreement.source
        terms = [Term.model_validate(t) for t in snap.get("terms", [])]
        entries[ver] = (src, terms)

    if agreement.version not in entries:
        entries[agreement.version] = (agreement.source, list(agreement.terms))

    if comparison is not None:
        proposed = proposed_version(comparison)
        if proposed.version not in entries:
            draft_terms = [
                Term(id=t.id, kind=t.kind, text=t.text, source_ids=t.source_ids, edited=t.edited)
                for t in proposed.terms
            ]
            entries[proposed.version] = (comparison.note, draft_terms)

    resolved: dict[int, VersionSourceInfo] = {}
    for view in versions:
        pair = entries.get(view.version)
        if pair is None:
            continue
        source, raw_terms = pair
        if view.changes is not None and view.changes.previous_version is not None:
            scoped_ids = {
                row.id for row in view.changes.rows if row.operation in {"add", "modify"}
            }
        else:
            scoped_ids = {term.id for term in raw_terms}
        term_source_ids = {
            term.id: list(term.source_ids)
            for term in raw_terms
            if term.id in scoped_ids and term.source_ids
        }
        resolved[view.version] = VersionSourceInfo(
            version=view.version,
            source=source,
            term_source_ids=term_source_ids,
        )
    return resolved


def active_baseline(
    agreement: Agreement,
    raw_versions: list[dict[str, Any]],
) -> ComparisonBaseline | None:
    """Return the latest approved version, or confirmed V1 baseline if none approved yet."""
    approved_rows = [row for row in raw_versions if (row.get("status") or "").lower() == "approved"]
    if approved_rows:
        latest = max(approved_rows, key=lambda row: int(row.get("version") or 0))
        snap = latest.get("snapshot_json") or {}
        ver = int(latest.get("version") or snap.get("version") or 1)
        terms = [Term.model_validate(t) for t in snap.get("terms", [])]
        return ComparisonBaseline(id=agreement.id, version=ver, terms=terms)
    if agreement.status == "confirmed":
        return ComparisonBaseline(id=agreement.id, version=agreement.version, terms=list(agreement.terms))
    return None


def max_term_number(agreement: Agreement, raw_versions: list[dict[str, Any]], comparison: Comparison | None) -> int:
    """Find the highest numeric R<n> term ID across all versions so new IDs never collide."""
    highest = 0
    all_terms = list(agreement.terms) + list(agreement.outside_agreement)
    for row in raw_versions:
        snap = row.get("snapshot_json") or {}
        for item in snap.get("terms", []) + snap.get("outside_agreement", []):
            all_terms.append(Term.model_validate(item))
    if comparison is not None:
        for row in comparison.rows:
            if row.before:
                all_terms.append(row.before)
            if row.after:
                all_terms.append(row.after)
    for term in all_terms:
        if term.id.startswith("R") and term.id[1:].isdigit():
            highest = max(highest, int(term.id[1:]))
    return highest
