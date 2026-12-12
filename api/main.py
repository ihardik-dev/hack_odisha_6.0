from pathlib import Path
from typing import Annotated

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Query, UploadFile
from pydantic import BaseModel, StringConstraints

from .contracts import SavedTranscript, router, upload_note
from .providers import Client, api_key, provider_client
from .speech import OutputFormat
from .summary import Summary, summarize

load_dotenv(Path(__file__).resolve().parents[1] / ".env")
app = FastAPI(
    title="ScopeDiff",
    description="Summarise a voice note or create a V1 agreement from audio, a PDF or typed terms.",
)
app.include_router(router)


class SummaryInput(BaseModel):
    transcript: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=30000)]


class Analysis(SavedTranscript, Summary):
    pass


@app.get("/health")
async def health():
    return {"status": "ok"}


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
