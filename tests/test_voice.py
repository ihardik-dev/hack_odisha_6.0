import io
import json
import os
import unittest
import wave
from unittest.mock import AsyncMock, patch

import httpx

from api.main import app, provider_client
from api.speech import JOBS, STT_URL
from api.summary import URL


def recording(seconds=1):
    stream = io.BytesIO()
    with wave.open(stream, "wb") as wav:
        wav.setparams((1, 2, 8000, 0, "NONE", ""))
        wav.writeframes(bytes(16000 * seconds))
    return {"file": ("note.wav", stream.getvalue(), "audio/wav")}


class VoiceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        keys = patch.dict(os.environ, GNANI_API_KEY="test", ADAPTION_API_KEY="test")
        keys.start()
        self.addCleanup(keys.stop)
        self.responses = []
        self.requests = []

        def respond(request):
            self.requests.append(request)
            status, body = self.responses.pop(0)
            return httpx.Response(status, json=body)

        async def mock_client():
            async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
                yield client

        app.dependency_overrides[provider_client] = mock_client
        self.addCleanup(app.dependency_overrides.pop, provider_client)
        self.client = await self.enterAsyncContext(httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test",
        ))

    async def test_full_pipeline(self):
        summary = {
            "english_translation": "How much will Razorpay cost? Wait for now.",
            "summary": "Implementation deferred.",
            "questions": ["How much will Razorpay cost?"],
            "unresolved_points": ["Price"], "decisions": [], "action_items": [],
        }
        self.responses = [
            (200, {"transcript": "Razorpay ka kitna lagega? Abhi ruk jao."}),
            (200, {"choices": [{"finish_reason": "stop", "message": {
                "content": json.dumps(summary),
            }}]}),
        ]
        response = await self.client.post("/api/analyze", files=recording())
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["questions"], summary["questions"])
        self.assertEqual(response.json()["playback"], "Full note")
        self.assertEqual([str(r.url) for r in self.requests], [STT_URL, URL])
        self.assertIn(b"transliterate", self.requests[0].content)
        self.assertNotIn("X-API-Key-ID", self.requests[1].headers)

    @patch("api.speech.asyncio.sleep", new_callable=AsyncMock)
    async def test_batch_reuses_job_after_throttle(self, sleep):
        self.responses = [
            (201, {"job_id": "abc"}), (429, {}), (202, {"status": "STARTING"}),
            (200, {"status": "COMPLETED"}),
            (200, {"data": [{"transcript_url": "https://storage.example/test"}]}),
            (200, {"full_transcript": "Hello", "segments": [
                {"start_time": 0.42, "end_time": 1.2, "text": "Hello"},
                {"start_time": 1.2, "end_time": 2, "text": ""},
            ]}),
        ]
        response = await self.client.post("/api/transcribe?timed=true", files=recording(31))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["segments"], [
            {"start_ms": 420, "end_ms": 1200, "text": "Hello"},
        ])
        self.assertEqual(sum(str(r.url) == JOBS for r in self.requests), 1)
        self.assertNotIn("X-API-Key-ID", self.requests[-1].headers)

    async def test_long_note_keeps_order_without_inventing_timestamps(self):
        self.responses = [(200, {"transcript": "First."}), (200, {"transcript": "Second."})]
        response = await self.client.post("/api/transcribe", files=recording(31))
        self.assertEqual(response.json()["transcript"], "First. Second.")
        self.assertEqual(response.json()["segments"], [])
        self.assertIn(b"previous_text", self.requests[1].content)
        self.assertIn(b"First.", self.requests[1].content)

    async def test_invalid_uploads_never_reach_providers(self):
        for files, status in [
            ({"file": ("bad.mp3", b"invalid")}, 422),
            (recording(301), 413),
            ({"file": ("large.wav", bytes(10_000_001))}, 413),
        ]:
            response = await self.client.post("/api/analyze", files=files)
            self.assertEqual(response.status_code, status)
        self.assertFalse(self.requests)

    async def test_truncation_stops_analysis(self):
        self.responses = [(200, {"transcript": "partial", "truncated": True})]
        response = await self.client.post("/api/analyze", files=recording())
        self.assertEqual(response.status_code, 502)
        self.assertEqual(len(self.requests), 1)

    async def test_bad_summary_and_provider_errors(self):
        for status, body, expected in [
            (200, {"choices": [{"finish_reason": "stop", "message": {"content": "{}"}}]}, 502),
            (403, {"message": "private upstream detail"}, 503),
            (429, {}, 429),
        ]:
            self.responses = [(status, body)]
            response = await self.client.post("/api/summarize", json={"transcript": "Hello"})
            self.assertEqual(response.status_code, expected)
            self.assertNotIn("private upstream detail", response.text)
