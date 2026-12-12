import asyncio
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, StringConstraints

from .contracts import SavedTranscript, router, upload_note
from .db import db_enabled, init_schema
from .providers import Client, api_key, provider_client
from .speech import OutputFormat
from .storage import storage_enabled
from .summary import Summary, summarize

if "unittest" not in sys.modules and "pytest" not in sys.modules:
    load_dotenv(Path(__file__).resolve().parents[1] / ".env")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    await asyncio.to_thread(init_schema)
    yield


app = FastAPI(
    title="Verbatim",
    description="Summarise a voice note or create a V1 agreement from audio, a PDF or typed terms.",
    lifespan=lifespan,
)
app.include_router(router)

WEB_DIST_DIR = Path(__file__).resolve().parents[1] / "web" / "dist"


class SummaryInput(BaseModel):
    transcript: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=30000)]


class Analysis(SavedTranscript, Summary):
    pass


@app.get("/health")
async def health():
    return {
        "status": "ok",
        "postgres": db_enabled(),
        "object_storage": storage_enabled(),
    }


async def read_note(
    file: UploadFile,
    client: Client,
    style: Annotated[OutputFormat, Query(description="Transcript format for untimed uploads.")] = "transliterate",
    timed: Annotated[bool, Query(description="Use slower batch mode with timestamps and codemix.")] = False,
) -> SavedTranscript:
    return await upload_note(file, client, style, timed)


@app.post("/api/transcribe")
async def transcribe_note(note: Annotated[SavedTranscript, Depends(read_note)]) -> SavedTranscript:
    return note


@app.post("/api/summarize")
async def summarize_text(body: SummaryInput, client: Client) -> Summary:
    return await summarize(client, body.transcript)


def check_reasoning_key() -> None:
    api_key("Adaption")


@app.post("/api/analyze", dependencies=[Depends(check_reasoning_key)])
async def analyze(note: Annotated[SavedTranscript, Depends(read_note)], client: Client) -> Analysis:
    summary = await summarize(client, note.transcript)
    return Analysis(**note.model_dump(), **summary.model_dump())


@app.get("/{full_path:path}", include_in_schema=False)
async def serve_spa(full_path: str) -> FileResponse:
    if full_path == "api" or full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="Not found")

    dist_root = WEB_DIST_DIR.resolve()
    if full_path:
        candidate = (dist_root / full_path).resolve()
        if candidate.is_relative_to(dist_root) and candidate.is_file():
            return FileResponse(candidate)
        if full_path.startswith("assets/"):
            raise HTTPException(status_code=404, detail="Not found")

    index_file = dist_root / "index.html"
    if not index_file.is_file():
        raise HTTPException(status_code=404, detail="Frontend build not found")
    return FileResponse(index_file)
