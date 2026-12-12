"""Version history, sanitized share snapshots, and client approval helpers."""

from dataclasses import dataclass
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from .agreements import Agreement, Term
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


class AgreementVersion(BaseModel):
    agreement_id: str
    version: int
    revision: int
    status: Literal["draft", "confirmed", "approved"]
    label: str
    terms: list[SharedTerm]
    approval: ApprovalInfo | None = None
    created_at: str | None = None


class VersionHistory(BaseModel):
    agreement_id: str
    current_baseline_version: int | None
    latest_approved_version: int | None
    versions: list[AgreementVersion]
    approvals: list[ApprovalInfo]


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
    current_baseline = latest_approved or confirmed_baseline
    return versions, approvals, current_baseline, latest_approved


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
