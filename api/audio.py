import io
import struct
import subprocess
import wave
from pathlib import Path
from tempfile import TemporaryDirectory

import imageio_ffmpeg
from fastapi import HTTPException, UploadFile
from starlette.concurrency import run_in_threadpool

MAX_BYTES = 10_000_000
MAX_SECONDS = 300
RATE = 16_000
BYTES_PER_SECOND = RATE * 2  # Mono, signed 16-bit PCM


async def normalize(upload: UploadFile) -> tuple[bytes, int]:
    if upload.size is not None and upload.size > MAX_BYTES:
        raise HTTPException(413, "Upload a voice note up to 10 MB.")
    data = await upload.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise HTTPException(413, "Upload a voice note up to 10 MB.")
    if not data:
        raise HTTPException(422, "The uploaded file is empty.")
    return await run_in_threadpool(decode, data)


def decode(data: bytes) -> tuple[bytes, int]:
    # Use a seekable input for M4A files whose metadata follows the audio.
    with TemporaryDirectory() as folder:
        path = Path(folder) / "input"
        path.write_bytes(data)
        try:
            result = subprocess.run(
                [
                    imageio_ffmpeg.get_ffmpeg_exe(),
                    "-nostdin", "-v", "error", "-xerror",
                    "-protocol_whitelist", "file",
                    "-format_whitelist", "wav,mp3,mov,ogg,matroska,webm,aac,flac",
                    "-i", str(path), "-map", "0:a:0",
                    "-t", str(MAX_SECONDS + 1), "-ac", "1", "-ar", str(RATE),
                    "-f", "s16le", "pipe:1",
                ],
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=30,
                check=True,
            )
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            raise HTTPException(422, "Cannot decode audio. Try WAV, MP3, M4A or Ogg/Opus.") from None
        except (RuntimeError, OSError):
            raise HTTPException(503, "FFmpeg is unavailable on the server.") from None

    pcm = result.stdout
    if not pcm:
        raise HTTPException(422, "No audio samples found.")
    if len(pcm) > MAX_SECONDS * BYTES_PER_SECOND:
        raise HTTPException(413, "Upload a recording of five minutes or less.")

    return encode_wav(pcm), (len(pcm) * 1000 + BYTES_PER_SECOND - 1) // BYTES_PER_SECOND


def encode_wav(pcm: bytes) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as audio:
        audio.setparams((1, 2, RATE, 0, "NONE", ""))
        audio.writeframes(pcm)
    return buffer.getvalue()


def short_clips(wav: bytes):
    """Split normalized WAV at a quiet 100 ms window near each REST limit."""
    with wave.open(io.BytesIO(wav), "rb") as source:
        pcm = source.readframes(source.getnframes())
    window = BYTES_PER_SECOND // 10

    def energy(offset: int) -> int:
        samples = struct.iter_unpack("<h", pcm[offset:offset + window])
        return sum(value * value for (value,) in samples)

    start = 0
    while len(pcm) - start > 30 * BYTES_PER_SECOND:
        candidates = range(start + 29 * BYTES_PER_SECOND, start + 25 * BYTES_PER_SECOND, -window)
        end = min(candidates, key=energy) + window // 2
        yield encode_wav(pcm[start:end])
        start = end
    yield encode_wav(pcm[start:])
