import asyncio
import json
from typing import Literal

import httpx
from fastapi import HTTPException
from pydantic import BaseModel

from .audio import short_clips
from .providers import api_key, request_json

STT_URL = "https://api.vachana.ai/stt/v3"
JOBS = STT_URL + "/batch/jobs"
OutputFormat = Literal["transliterate", "codemix"]


class Segment(BaseModel):
    start_ms: int
    end_ms: int
    text: str


class Transcript(BaseModel):
    transcript: str
    duration_ms: int
    format: OutputFormat
    playback: Literal["Full note", "Timed segments"]
    segments: list[Segment]


def parse_result(body: dict, duration_ms: int, style: OutputFormat) -> Transcript:
    text = body.get("full_transcript") or body.get("transcript")
    if body.get("truncated") or body.get("success") is False:
        raise HTTPException(502, "Gnani could not transcribe the full recording.")
    if not isinstance(text, str):
        raise HTTPException(502, "Missing transcript from Gnani.")
    if not text.strip():
        raise HTTPException(422, "No speech detected. Try a clearer recording.")

    segments = []
    raw_segments = body.get("segments")
    for item in raw_segments if isinstance(raw_segments, list) else []:
        try:
            start = round(float(item["start_time"]) * 1000)
            end = round(float(item["end_time"]) * 1000)
            words = item["text"].strip()
        except (KeyError, ValueError, TypeError, AttributeError, OverflowError):
            continue
        if words and 0 <= start < end <= duration_ms:
            segments.append(Segment(start_ms=start, end_ms=end, text=words))
    return Transcript(
        transcript=text.strip(), duration_ms=duration_ms, format=style,
        playback="Timed segments" if segments else "Full note", segments=segments,
    )


async def job_request(client: httpx.AsyncClient, headers: dict, method: str, url: str) -> dict:
    # Only retry explicit throttling on an existing job. Never resubmit the audio.
    for delay in (0, 10, 20):
        if delay:
            await asyncio.sleep(delay)
        try:
            return await request_json(client, "Gnani", method, url, headers=headers)
        except HTTPException as error:
            if error.status_code != 429 or delay == 20:
                raise


async def batch(client: httpx.AsyncClient, headers: dict, audio: tuple) -> dict:
    config = {"model": "prisma-v3.0", "language_code": "indic-auto", "format": "codemix"}
    job = await request_json(
        client, "Gnani", "POST", JOBS, headers=headers,
        files={"config": (None, json.dumps(config), "application/json"), "files": audio},
    )
    job_id = job.get("job_id")
    if not isinstance(job_id, str) or not job_id:
        raise HTTPException(502, "Gnani did not return a job ID.")
    url = f"{JOBS}/{job_id}"
    await job_request(client, headers, "POST", url + "/start")
    for _ in range(24):
        await asyncio.sleep(10)
        result = await job_request(client, headers, "GET", url)
        status = result.get("status")
        if status == "COMPLETED":
            break
        if status not in {"CREATED", "STARTING", "QUEUED", "IN_PROGRESS", "PROCESSING"}:
            raise HTTPException(502, "Gnani could not complete the batch transcription.")
    else:
        raise HTTPException(504, "Batch transcription took too long. Try a shorter note.")

    files = await job_request(client, headers, "GET", url + "/files")
    try:
        download = httpx.URL(files["data"][0]["transcript_url"])
        if download.scheme != "https" or not download.host:
            raise ValueError
    except (KeyError, IndexError, TypeError, ValueError, httpx.InvalidURL):
        raise HTTPException(502, "Gnani did not supply a transcript download.") from None
    # The storage URL is already signed. Never forward the Gnani key to it.
    return await request_json(client, "Gnani", "GET", str(download), follow_redirects=True)


async def transcribe(
    client: httpx.AsyncClient, wav: bytes, duration_ms: int, style: OutputFormat, timed: bool,
) -> Transcript:
    headers = {"X-API-Key-ID": api_key("Gnani")}
    audio = ("note.wav", wav, "audio/wav")
    if timed:
        result = await batch(client, headers, audio)
        return parse_result(result, duration_ms, "codemix")

    config = {"model": "prisma-v3.0", "language_code": "indic-auto", "format": style}
    parts = []
    for clip in short_clips(wav):
        result = await request_json(
            client, "Gnani", "POST", STT_URL, headers=headers,
            data=config, files={"audio_file": ("note.wav", clip, "audio/wav")},
        )
        if duration_ms <= 30_000:
            return parse_result(result, duration_ms, style)
        if result.get("transcript") == "" and not result.get("truncated") and result.get("success") is not False:
            continue  # A pause can occupy an entire clip.
        part = parse_result(result, duration_ms, style)
        parts.append(part.transcript)
        config["previous_text"] = part.transcript[-600:]
    return parse_result({"transcript": " ".join(parts)}, duration_ms, style)
