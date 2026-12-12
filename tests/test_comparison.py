import asyncio
import json
import os
import unittest
from unittest.mock import patch

import httpx

from api.audio import BYTES_PER_SECOND, encode_wav
from api.contracts import records
from api.main import app, provider_client
from api.speech import STT_URL


def finding(operation, target, text, passage, kind="included"):
    return dict(operation=operation, target_id=target, kind=kind, text=text, source_ids=[passage])


class ComparisonTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        keys = patch.dict(os.environ, GNANI_API_KEY="test", ADAPTION_API_KEY="test")
        keys.start()
        self.addCleanup(keys.stop)
        self.addCleanup(records.clear)
        self.upload = {"file": ("note.wav", encode_wav(bytes(BYTES_PER_SECOND)), "audio/wav")}
        self.speech_calls = 0
        self.transcript = (
            "Guest booking please. Add WhatsApp too. Razorpay ka kitna lagega? "
            "Abhi payments mat lagana. Movie tomorrow?"
        )
        self.comparisons = 0
        self.started = asyncio.Event()
        self.resume = asyncio.Event()
        self.resume.set()
        self.findings = [
            finding("modify", "R2", "Allow guest booking", 1),
            finding("add", None, "Send WhatsApp confirmations", 2),
            finding("question", "R4", "Razorpay pricing?", 3, "outside"),
            finding("deferred", "R4", "Defer online payments", 4, "outside"),
            finding("unrelated", None, "Movie tomorrow?", 5, "outside"),
        ]

        async def respond(request):
            if str(request.url) == STT_URL:
                self.speech_calls += 1
                return httpx.Response(200, json={"transcript": self.transcript})
            payload = json.loads(request.content)
            if payload["response_format"]["json_schema"]["name"] == "agreement":
                items = [
                    {"kind": kind, "text": text, "source_ids": [i]}
                    for i, (kind, text) in enumerate([
                        ("included", "Table bookings"), ("included", "Mandatory login"),
                        ("included", "Email confirmations"), ("excluded", "Online payments"),
                        ("financial", "INR 15000"), ("deadline", "20 December"),
                    ], 1)
                ]
            else:
                self.comparisons += 1
                self.started.set()
                await self.resume.wait()
                items = self.findings
            content = json.dumps({"items": items})
            return httpx.Response(200, json={"choices": [
                {"finish_reason": "stop", "message": {"content": content}},
            ]})

        async def mock_client():
            async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
                yield client

        app.dependency_overrides[provider_client] = mock_client
        self.addCleanup(app.dependency_overrides.pop, provider_client)
        self.client = await self.enterAsyncContext(httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://test",
        ))
        result = await self.client.post("/api/contracts/structure", json={
            "text": "Table bookings. Mandatory login. Email confirmations. No payments. INR 15000. 20 December.",
        })
        self.path = "/api/contracts/" + result.json()["id"]

    async def confirm(self):
        result = await self.client.post(self.path + "/confirm", json={"revision": 1})
        return result.json()

    async def preview(self):
        result = await self.client.get(self.path + "/draft")
        self.assertEqual(result.status_code, 200)
        return {term["id"]: term for term in result.json()["terms"]}

    async def review(self, revision, *changes):
        return await self.client.patch(self.path + "/diff", json={
            "revision": revision, "changes": changes,
        })

    async def test_baseline_evidence_and_individual_decisions(self):
        original = await self.confirm()
        response = await self.client.post(self.path + "/compare", files=self.upload)
        self.assertEqual(response.status_code, 200, response.text)
        diff = response.json()
        self.assertEqual(diff["rows"][1]["before"]["text"], "Mandatory login")
        self.assertEqual(diff["rows"][1]["source_ids"], [1])
        self.assertEqual(diff["note"]["passages"][0]["text"], "Guest booking please.")
        self.assertTrue((await self.client.get(diff["audio_url"])).content.startswith(b"RIFF"))
        self.assertEqual([f["operation"] for f in diff["outside_agreement"]],
                         ["question", "deferred", "unrelated"])
        terms = await self.preview()
        self.assertEqual(terms["R2"]["source"], "note")
        self.assertEqual(terms["R7"]["text"], "Send WhatsApp confirmations")
        for key in ("R1", "R3", "R4", "R5", "R6"):
            self.assertEqual(terms[key]["source"], "baseline")
        self.assertEqual(terms["R4"]["kind"], "excluded")
        result = await self.review(1, {"id": "R2", "action": "edit", "text": "Guests may book"},
                                   {"id": "R7", "action": "dismiss"})
        self.assertEqual(result.status_code, 200)
        edited = await self.preview()
        self.assertNotIn("R7", edited)
        self.assertEqual(edited["R2"]["text"], "Guests may book")
        again = await self.client.post(self.path + "/compare", data={"note_id": diff["note"]["note_id"]})
        self.assertEqual(again.json(), result.json())
        self.assertEqual(self.comparisons, 1)
        self.assertEqual((await self.client.get(self.path)).json(), original)

    async def test_removal_conflict_and_exclusion_reversal(self):
        await self.confirm()
        self.findings = [
            finding("remove", "R3", "Stop emails", 2),
            finding("modify", "R4", "Include payments", 3),
            finding("modify", "R5", "INR 18000", 4, "financial"),
            finding("modify", "R5", "INR 17000", 5, "financial"),
        ]
        result = await self.client.post(self.path + "/compare", files=self.upload)
        self.assertEqual(result.json()["rows"][3]["review"], "needs_confirmation")
        self.assertEqual(len(result.json()["outside_agreement"]), 2)
        terms = await self.preview()
        self.assertNotIn("R3", terms)
        self.assertEqual(terms["R4"]["kind"], "excluded")
        self.assertEqual(terms["R5"]["text"], "INR 15000")
        result = await self.review(1, {"id": "R4", "action": "accept"}, {"id": "R3", "action": "dismiss"})
        self.assertEqual(result.status_code, 200)
        terms = await self.preview()
        self.assertEqual(terms["R4"]["kind"], "included")
        self.assertIn("R3", terms)

    async def test_invalid_or_stale_review_cannot_partially_apply(self):
        await self.confirm()
        result = await self.client.post(self.path + "/compare", files=self.upload)
        dismiss = {"id": "R2", "action": "dismiss"}
        for invalid in [dismiss, {"id": "R7", "action": "edit"}, {"id": "R1", "action": "accept"}]:
            self.assertEqual((await self.review(1, dismiss, invalid)).status_code, 422)
        self.assertEqual((await self.client.get(self.path + "/diff")).json(), result.json())
        self.assertEqual((await self.review(1, dismiss)).status_code, 200)
        self.assertEqual((await self.review(1, dismiss)).status_code, 409)
        self.assertEqual((await self.preview())["R2"]["text"], "Mandatory login")

    async def test_exclusion_edits_require_review_even_when_model_keeps_old_category(self):
        await self.confirm()
        self.findings = [finding("modify", "R4", "Add payments", 3, "excluded")]
        result = await self.client.post(self.path + "/compare", files=self.upload)
        self.assertEqual(result.json()["rows"][3]["review"], "needs_confirmation")
        self.assertEqual((await self.preview())["R4"]["text"], "Online payments")
        self.findings = [finding("include", "R4", "Include payments", 3, "excluded")]
        replacement = await self.client.post(
            self.path + "/compare", files=self.upload, data={"replace_revision": 1},
        )
        self.assertEqual(replacement.json()["rows"][3]["after"]["kind"], "included")
        self.assertEqual((await self.preview())["R4"]["kind"], "excluded")
        await self.review(2, {"id": "R4", "action": "accept"})
        self.assertEqual((await self.preview())["R4"]["kind"], "included")

    async def test_uncertain_deadline_and_conditional_work_override_bad_predictions(self):
        await self.confirm()
        self.transcript = (
            "Delivery Saturday ya Sunday, abhi decide nahi kiya hai. "
            "Agar budget allow kare toh dark mode bhi add karna."
        )
        self.findings = [
            finding("remove", "R6", "Remove deadline", 1, "deadline"),
            finding("add", None, "Include dark mode", 2),
        ]
        result = await self.client.post(self.path + "/compare", files=self.upload)
        outside = result.json()["outside_agreement"]
        self.assertEqual([item["operation"] for item in outside], ["ambiguous", "conditional"])
        terms = await self.preview()
        self.assertEqual(len(terms), 6)
        self.assertEqual(terms["R6"]["text"], "20 December")

    async def test_failed_comparison_can_retry_saved_note(self):
        result = await self.client.post(self.path + "/compare", files=self.upload)
        self.assertEqual(result.status_code, 409)
        self.assertEqual(self.speech_calls, 0)
        await self.confirm()
        self.findings = [finding("modify", "R99", "Invented", 1)]
        result = await self.client.post(self.path + "/compare", files=self.upload)
        self.assertEqual(result.status_code, 502)
        note = {"note_id": result.json()["detail"]["note_id"]}
        self.findings = [finding("add", None, "Invalid passage", 99)]
        self.assertEqual((await self.client.post(self.path + "/compare", data=note)).status_code, 502)
        self.assertEqual((await self.client.get(self.path + "/diff")).status_code, 404)
        self.findings = [finding("add", None, "WhatsApp", 2)]
        result = await self.client.post(self.path + "/compare", data=note)
        self.assertEqual(result.json()["rows"][-1]["id"], "R7")
        self.assertEqual(self.speech_calls, 1)

    async def test_concurrent_replacement_preserves_newer_review(self):
        await self.confirm()
        await self.client.post(self.path + "/compare", files=self.upload)
        self.started.clear()
        self.resume.clear()
        replacement = asyncio.create_task(self.client.post(
            self.path + "/compare", files=self.upload, data={"replace_revision": 1},
        ))
        await asyncio.wait_for(self.started.wait(), timeout=5)
        review = await self.review(1, {"id": "R2", "action": "dismiss"})
        self.resume.set()
        self.assertEqual((await replacement).status_code, 409)
        self.assertEqual((await self.client.get(self.path + "/diff")).json(), review.json())

    async def test_compare_pdf_and_manual_replace_and_approve(self):
        import pymupdf

        await self.confirm()
        doc = pymupdf.open()
        doc.new_page().insert_text((72, 72), "Guest booking please.")
        doc.new_page().insert_text((72, 72), "Add WhatsApp confirmations.")
        pdf_bytes = doc.tobytes()
        doc.close()

        # Dual input must be rejected with 422 before hitting providers.
        dual = await self.client.post(
            self.path + "/compare",
            files={"file": ("update.pdf", pdf_bytes, "application/pdf")},
            data={"text": "Also add SMS."},
        )
        self.assertEqual(dual.status_code, 422)

        # Corrupted PDF must be rejected with 422 cleanly.
        bad_pdf = await self.client.post(
            self.path + "/compare",
            files={"file": ("broken.pdf", b"%PDF-1.4\ncorrupt", "application/pdf")},
        )
        self.assertEqual(bad_pdf.status_code, 422)

        # Compare V1 against a valid multi-page Contract PDF.
        self.findings = [
            finding("modify", "R2", "Allow guest booking", 1),
            finding("add", None, "Send WhatsApp confirmations", 2),
        ]
        pdf_res = await self.client.post(
            self.path + "/compare",
            files={"file": ("addendum.pdf", pdf_bytes, "application/pdf")},
        )
        self.assertEqual(pdf_res.status_code, 200)
        pdf_diff = pdf_res.json()
        self.assertEqual(self.speech_calls, 0)
        self.assertEqual(pdf_diff["note"]["kind"], "pdf")
        self.assertIsNone(pdf_diff["note"]["note_id"])
        self.assertEqual(pdf_diff["audio_url"], "")
        self.assertEqual([p["page"] for p in pdf_diff["note"]["passages"]], [1, 2])
        draft = await self.preview()
        self.assertEqual(draft["R2"]["text"], "Allow guest booking")

        # Replacing a PDF comparison without replace_revision must return 409 (not None == None!).
        conflict = await self.client.post(
            self.path + "/compare",
            data={"text": "Manual update clause."},
        )
        self.assertEqual(conflict.status_code, 409)

        # Replace PDF comparison using manual specifications with replace_revision=1.
        self.findings = [finding("add", None, "Include priority support", 1)]
        manual_res = await self.client.post(
            self.path + "/compare",
            data={"text": "Include priority support.", "replace_revision": "1"},
        )
        self.assertEqual(manual_res.status_code, 200)
        manual_diff = manual_res.json()
        self.assertEqual(manual_diff["revision"], 2)
        self.assertEqual(manual_diff["note"]["kind"], "manual")
        self.assertIsNone(manual_diff["note"]["note_id"])
        self.assertEqual(manual_diff["audio_url"], "")

        # Draft preview, share link, and one-action approval work on non-voice V2 comparisons.
        draft_res = await self.client.get(self.path + "/draft")
        self.assertEqual(draft_res.status_code, 200)
        self.assertIsNone(draft_res.json()["note_id"])

        share_res = await self.client.post(self.path + "/share", json={"version": 2})
        self.assertEqual(share_res.status_code, 200)
        token = share_res.json()["token"]
        approve_res = await self.client.post(f"/api/share/{token}/approve")
        self.assertEqual(approve_res.status_code, 200)
        self.assertEqual(approve_res.json()["version"], 2)
        self.assertEqual(approve_res.json()["status"], "approved")
