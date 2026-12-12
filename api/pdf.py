from concurrent.futures import ThreadPoolExecutor
import asyncio

import pymupdf
from fastapi import HTTPException, UploadFile

from .agreements import MAX_CHARS, Source, passages_for

# Keep all MuPDF calls on one worker and off the API event loop.
_pdf_worker = ThreadPoolExecutor(max_workers=1)
MAX_PDF_BYTES = 10_000_000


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
