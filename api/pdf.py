from concurrent.futures import ThreadPoolExecutor
import asyncio
import html
import io

import pymupdf
from fastapi import HTTPException, UploadFile

from .agreements import MAX_CHARS, Source, passages_for
from .sharing import AgreementVersion

# Keep all MuPDF calls on one worker and off the API event loop.
_pdf_worker = ThreadPoolExecutor(max_workers=1)
MAX_PDF_BYTES = 10_000_000

_CATEGORY_ORDER = (
    ("included", "Included Scope"),
    ("excluded", "Excluded from Scope"),
    ("financial", "Financial Terms"),
    ("deadline", "Deadlines"),
    ("condition", "Conditions"),
)


def read_pages(data: bytes) -> Source:
    if b"%PDF-" not in data[:1024]:
        raise HTTPException(422, "Upload a PDF or enter the details manually.")
    passages = []
    length = 0
    try:
        with pymupdf.open(stream=data, filetype="pdf") as document:
            if document.needs_pass:
                raise HTTPException(422, "This PDF is locked. Upload an unlocked copy or type the terms.")
            if document.page_count > 100:
                raise HTTPException(413, "Upload up to 100 pages or paste the relevant terms.")
            for number, page in enumerate(document, 1):
                text = page.get_text("text", sort=True).strip()
                if not text and not page.get_images():
                    continue
                if not any(c.isalnum() for c in text) or "\ufffd" in text:
                    raise HTTPException(422, f"Cannot read page {number}. Paste the terms manually.")
                length += len(text)
                if length > MAX_CHARS:
                    raise HTTPException(413, "PDF text exceeds 60,000 characters. Paste the relevant terms.")
                passages.extend(passages_for(text, number, len(passages)))
    except (pymupdf.FileDataError, RuntimeError, ValueError):
        raise HTTPException(422, "Unreadable PDF. Paste the terms manually.") from None
    if not passages:
        raise HTTPException(422, "No readable text. Paste the terms manually.")
    return Source(kind="pdf", passages=passages)


async def extract_pdf(file: UploadFile) -> Source:
    data = await file.read(MAX_PDF_BYTES + 1)
    if len(data) > MAX_PDF_BYTES:
        raise HTTPException(413, "Upload a PDF up to 10 MB.")
    return await asyncio.get_running_loop().run_in_executor(_pdf_worker, read_pages, data)


def build_agreement_pdf(version_view: AgreementVersion) -> bytes:
    """Render a sanitized agreement version (no private notes or outside chatter) to PDF bytes."""
    esc = lambda value: html.escape(str(value), quote=True)
    if version_view.status == "approved":
        badge_bg, badge_fg = "#dcfce7", "#166534"
        banner_text = f"APPROVED AGREEMENT — VERSION {version_view.version}"
    elif version_view.status == "confirmed":
        badge_bg, badge_fg = "#fef3c7", "#92400e"
        banner_text = f"CONFIRMED BASELINE — VERSION {version_view.version} (NOT CLIENT APPROVED)"
    else:
        badge_bg, badge_fg = "#fee2e2", "#991b1b"
        banner_text = f"DRAFT — VERSION {version_view.version} (REVISION {version_view.revision}) — NOT APPROVED"

    sections = []
    for kind, heading in _CATEGORY_ORDER:
        items = [term for term in version_view.terms if term.kind == kind]
        if not items:
            continue
        rows = "".join(
            f"<li><strong>{esc(term.id)}</strong>: {esc(term.text)}</li>"
            for term in items
        )
        sections.append(f"<h2>{esc(heading)}</h2><ul>{rows}</ul>")

    if not sections:
        sections.append("<p>No agreement terms recorded for this version.</p>")

    approval_block = ""
    if version_view.approval:
        ap = version_view.approval
        recorded = esc(ap.recorded_at or "recorded")
        approval_block = (
            f"<div class='approval'>"
            f"<strong>Approval Record:</strong> Decision: {esc(ap.decision)} | "
            f"Version: V{ap.version} | Time: {recorded}<br/>"
            f"<span>{esc(ap.verification_note)}</span>"
            f"</div>"
        )
    else:
        approval_block = (
            "<div class='notice'>"
            "<strong>Approval Status:</strong> This document is not client-approved. "
            "Downloading or sharing it does not constitute approval."
            "</div>"
        )

    document_html = f"""<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8"/>
<style>
  body {{ font-family: sans-serif; font-size: 11pt; line-height: 1.45; color: #111827; font-variant-ligatures: none; overflow-wrap: break-word; }}
  h1 {{ font-size: 17pt; margin: 0 0 6pt 0; }}
  .meta {{ color: #4b5563; font-size: 9.5pt; margin-bottom: 10pt; }}
  .badge {{ background: {badge_bg}; color: {badge_fg}; padding: 6pt 10pt; font-weight: bold; border-radius: 4pt; margin-bottom: 14pt; }}
  h2 {{ font-size: 12pt; margin: 14pt 0 5pt 0; border-bottom: 1pt solid #e5e7eb; padding-bottom: 2pt; }}
  ul {{ margin: 4pt 0 10pt 16pt; padding: 0; }}
  li {{ margin-bottom: 5pt; overflow-wrap: break-word; }}
  .approval, .notice {{ margin-top: 16pt; padding: 8pt 10pt; background: #f3f4f6; border-radius: 4pt; font-size: 9.5pt; }}
</style>
</head>
<body>
  <h1>ScopeDiff Agreement</h1>
  <div class="meta">Agreement ID: {esc(version_view.agreement_id)} | Label: {esc(version_view.label)}</div>
  <div class="badge">{esc(banner_text)}</div>
  {''.join(sections)}
  {approval_block}
</body>
</html>"""

    buf = io.BytesIO()
    story = pymupdf.Story(document_html)
    writer = pymupdf.DocumentWriter(buf)
    mediabox = pymupdf.paper_rect("a4")
    where = mediabox + (36, 36, -36, -36)
    more = True
    for _ in range(100):
        if not more:
            break
        device = writer.begin_page(mediabox)
        more, _ = story.place(where)
        story.draw(device, None)
        writer.end_page()
    writer.close()
    return buf.getvalue()


async def render_agreement_pdf(version_view: AgreementVersion) -> bytes:
    return await asyncio.get_running_loop().run_in_executor(_pdf_worker, build_agreement_pdf, version_view)
