import json
import os
import unittest
from unittest.mock import patch

import httpx
import pymupdf

from api import db, storage
from api.audio import BYTES_PER_SECOND, encode_wav
from api.contracts import records
from api.main import app, provider_client
from api.speech import JOBS, STT_URL
from tests.test_persistence import FakeObjectStore, FakePostgresStore


def recording():
    return {"file": ("note.wav", encode_wav(bytes(BYTES_PER_SECOND)), "audio/wav")}


def make_pdf():
    with pymupdf.open() as doc:
        doc.new_page().insert_text((40, 80), "Table booking requires login.")
        doc.new_page().insert_text((40, 80), "Online payments are excluded.")
        return doc.tobytes()


class AskAiTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        keys = patch.dict(os.environ, GNANI_API_KEY="test", ADAPTION_API_KEY="test")
        keys.start()
        self.addCleanup(keys.stop)
        self.addCleanup(records.clear)

        self.transcript = (
            "Login hata do, bina account ke booking chahiye. "
            "Email ke saath WhatsApp confirmation bhi chahiye. "
            "Razorpay ka kitna lagega? Abhi payment add mat karna."
        )
        self.segments = []
        self.extract_items = [
            {"kind": "included", "text": "Table booking", "source_ids": [1]},
            {"kind": "included", "text": "Mandatory login", "source_ids": [1]},
            {"kind": "included", "text": "Email confirmations", "source_ids": [1]},
            {"kind": "excluded", "text": "Online payments", "source_ids": [2]},
        ]
        self.compare_items = [
            {"operation": "modify", "target_id": "R2", "kind": "included", "text": "Guest booking without login", "source_ids": [1]},
            {"operation": "add", "target_id": None, "kind": "included", "text": "WhatsApp confirmations", "source_ids": [2]},
            {"operation": "question", "target_id": "R4", "kind": "outside", "text": "Razorpay pricing enquiry?", "source_ids": [3]},
            {"operation": "deferred", "target_id": "R4", "kind": "outside", "text": "Defer payment integration", "source_ids": [4]},
        ]
        self.qa_payloads = []
        self.qa_answer_factory = None
        self.qa_finish_reason = "stop"

        async def respond(request):
            url = str(request.url)
            if url == STT_URL:
                return httpx.Response(200, json={"transcript": self.transcript})
            if url == JOBS:
                return httpx.Response(200, json={"job_id": "job-1"})
            if url == f"{JOBS}/job-1/start":
                return httpx.Response(200, json={"status": "STARTING"})
            if url == f"{JOBS}/job-1":
                return httpx.Response(200, json={"status": "COMPLETED"})
            if url == f"{JOBS}/job-1/files":
                return httpx.Response(200, json={"data": [{"transcript_url": "https://files.example.com/t.json"}]})
            if url == "https://files.example.com/t.json":
                return httpx.Response(200, json={
                    "full_transcript": self.transcript,
                    "segments": self.segments,
                })
            body = json.loads(request.content.decode())
            schema_name = body["response_format"]["json_schema"]["name"]
            if schema_name == "agreement":
                content = json.dumps({"items": self.extract_items})
            elif schema_name == "comparison":
                content = json.dumps({"items": self.compare_items})
            elif schema_name == "voice_summary":
                content = json.dumps({
                    "english_translation": self.transcript,
                    "summary": "Casual conversation summary.",
                    "decisions": [],
                    "action_items": [],
                    "questions": [],
                    "unresolved_points": [],
                })
            else:
                qa_input = json.loads(body["messages"][1]["content"])
                self.qa_payloads.append((schema_name, qa_input))
                reply = self.qa_answer_factory(schema_name, qa_input)
                return httpx.Response(200, json={"choices": [
                    {"finish_reason": self.qa_finish_reason, "message": {"content": json.dumps(reply)}},
                ]})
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

    async def test_cafe_demo_razorpay_cites_audio_excerpt_draft_and_no_approval(self):
        agr = (await self.client.post("/api/contracts/create", files={"file": ("contract.pdf", make_pdf(), "application/pdf")})).json()
        agreement_id = agr["id"]
        await self.client.post(f"/api/contracts/{agreement_id}/confirm", json={"revision": 1})

        # Upload timed second voice note (simulating Razorpay enquiry + deferral).
        self.segments = [
            {"start_time": 0.0, "end_time": 0.3, "text": "Login hata do, bina account ke booking chahiye."},
            {"start_time": 0.3, "end_time": 0.6, "text": "Email ke saath WhatsApp confirmation bhi chahiye."},
            {"start_time": 0.6, "end_time": 0.8, "text": "Razorpay ka kitna lagega?"},
            {"start_time": 0.8, "end_time": 1.0, "text": "Abhi payment add mat karna."},
        ]
        with patch("api.speech.asyncio.sleep", return_value=None):
            note2_res = await self.client.post("/api/transcribe?timed=true", files=recording())
        self.assertEqual(note2_res.status_code, 200, note2_res.text)
        note2 = note2_res.json()
        note2_id = note2["note_id"]

        diff = (await self.client.post(f"/api/contracts/{agreement_id}/compare", data={"note_id": note2_id})).json()
        self.assertEqual(len(diff["outside_agreement"]), 2)

        def make_answer(_schema, qa_input):
            note_ref = f"note:{note2_id}"
            return {
                "answer": "The client asked for a price and deferred implementation. No recorded approval includes Razorpay.",
                "spoken_summary": "Client asked how much Razorpay would cost and said not to add payments right now.",
                "approval_status": "No formal client approval has been recorded; V1 is only confirmed as a baseline and excludes online payments.",
                "missing_evidence": None,
                "cited_passages": [
                    {"source_ref": note_ref, "passage_id": 3},
                    {"source_ref": note_ref, "passage_id": 4},
                    {"source_ref": note_ref, "passage_id": 3},  # Duplicate should be deduplicated
                ],
                "cited_terms": [
                    {"version": 1, "status": "confirmed", "term_id": "R4"},
                    {"version": 2, "status": "draft", "term_id": "OUT-1"},
                ],
                "cited_approvals": ["NO-CLIENT-APPROVAL", "NO-CLIENT-APPROVAL"],
            }

        self.qa_answer_factory = make_answer
        res = await self.client.post(
            f"/api/contracts/{agreement_id}/ask",
            json={"question": "Did the client ever approve Razorpay integration?"},
        )
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertEqual(body["mode"], "agreement")
        self.assertIn("No recorded approval", body["answer"])

        spoken = [c for c in body["citations"] if c["kind"] == "spoken"]
        self.assertEqual(len(spoken), 2)
        self.assertEqual(spoken[0]["note_id"], note2_id)
        self.assertEqual(spoken[0]["audio_url"], f"/api/notes/{note2_id}/audio")
        self.assertEqual(spoken[0]["playback"], "Timed segments")
        self.assertEqual((spoken[0]["start_ms"], spoken[0]["end_ms"]), (600, 800))
        self.assertEqual(spoken[0]["quote"], "Razorpay ka kitna lagega?")

        versions = [c for c in body["citations"] if c["kind"] == "version"]
        self.assertEqual({(v["version"], v["status"], v["term_id"]) for v in versions}, {
            (1, "confirmed", "R4"),
            (2, "draft", "OUT-1"),
        })
        approvals = [c for c in body["citations"] if c["kind"] == "approval"]
        self.assertEqual(len(approvals), 1)
        self.assertEqual(approvals[0]["decision"], "no_client_approval")

    async def test_casual_conversation_mode_works_without_agreement_and_explains_limits(self):
        self.transcript = "Kal Goa chalein? Budget 5000 rakhte hain."
        analyzed = (await self.client.post("/api/analyze", files=recording())).json()
        note_id = analyzed["note_id"]

        def make_answer(_schema, qa_input):
            self.assertNotIn("versions", qa_input)
            return {
                "answer": "They discussed going to Goa tomorrow with a budget of 5000.",
                "spoken_summary": "Proposed Goa trip tomorrow with a 5000 budget.",
                "approval_status": "No agreement exists for this conversation, so formal approval cannot be confirmed from the recording alone.",
                "missing_evidence": None,
                "cited_passages": [{"source_ref": f"note:{note_id}", "passage_id": 1}],
                "cited_terms": [],
                "cited_approvals": [],  # Server should automatically attach NO-AGREEMENT limit citation
            }

        self.qa_answer_factory = make_answer
        res = await self.client.post(f"/api/notes/{note_id}/ask", json={"question": "Did they confirm the Goa trip?"})
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertEqual(body["mode"], "conversation")
        spoken = [c for c in body["citations"] if c["kind"] == "spoken"]
        self.assertEqual(spoken[0]["playback"], "Full note")
        self.assertIsNone(spoken[0]["start_ms"])
        approvals = [c for c in body["citations"] if c["kind"] == "approval"]
        self.assertEqual(approvals[0]["decision"], "no_agreement")

    async def test_later_removal_does_not_hide_earlier_approved_version(self):
        agr = (await self.client.post("/api/contracts/structure", json={"text": "Table booking requires login. Online payments excluded."})).json()
        agreement_id = agr["id"]
        await self.client.post(f"/api/contracts/{agreement_id}/confirm", json={"revision": 1})

        # Simulate V2 approved with Razorpay, then V3 approved removing Razorpay.
        rec = records[agreement_id]
        v2_snap = {
            "id": agreement_id,
            "version": 2,
            "status": "approved",
            "source": rec.agreement.source.model_dump(mode="json"),
            "terms": [
                {"id": "R1", "kind": "included", "text": "Table booking", "source_ids": [1], "edited": False},
                {"id": "R4", "kind": "included", "text": "Razorpay integration", "source_ids": [2], "edited": False},
            ],
            "outside_agreement": [],
        }
        v3_snap = {
            "id": agreement_id,
            "version": 3,
            "status": "approved",
            "source": rec.agreement.source.model_dump(mode="json"),
            "terms": [
                {"id": "R1", "kind": "included", "text": "Table booking", "source_ids": [1], "edited": False},
            ],
            "outside_agreement": [],
        }
        rec.versions.extend([
            {"version": 2, "status": "approved", "snapshot_json": v2_snap},
            {"version": 3, "status": "approved", "snapshot_json": v3_snap},
        ])
        rec.approvals.extend([
            {"id": 10, "version": 2, "decision": "approved", "recorded_at": "2026-12-10T10:00:00Z"},
            {"id": 11, "version": 3, "decision": "approved", "recorded_at": "2026-12-11T10:00:00Z"},
        ])

        def make_answer(_schema, qa_input):
            versions_seen = [(v["version"], v["status"]) for v in qa_input["versions"]]
            self.assertEqual(versions_seen, [(1, "confirmed"), (2, "approved"), (3, "approved")])
            return {
                "answer": "Yes. Razorpay integration was formally approved in V2 and later removed in V3.",
                "spoken_summary": None,
                "approval_status": "Approved in V2 (APR-V2-10), then removed in approved V3 (APR-V3-11).",
                "missing_evidence": None,
                "cited_passages": [{"source_ref": "baseline_source", "passage_id": 2}],
                "cited_terms": [{"version": 2, "status": "approved", "term_id": "R4"}],
                "cited_approvals": ["APR-V2-10", "APR-V3-11"],
            }

        self.qa_answer_factory = make_answer
        res = await self.client.post(
            f"/api/contracts/{agreement_id}/ask",
            json={"question": "Did the client ever approve Razorpay integration?"},
        )
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertTrue(any(c["kind"] == "version" and c["version"] == 2 and c["term_id"] == "R4" for c in body["citations"]))
        self.assertTrue(any(c["kind"] == "approval" and c["version"] == 2 and c["decision"] == "approved" for c in body["citations"]))
        self.assertTrue(any(c["kind"] == "source" and c["source_kind"] == "manual" for c in body["citations"]))

    async def test_pdf_citation_preserves_page_and_missing_evidence_is_allowed(self):
        agr = (await self.client.post("/api/contracts/create", files={"file": ("contract.pdf", make_pdf(), "application/pdf")})).json()
        agreement_id = agr["id"]

        def make_answer(_schema, _qa_input):
            return {
                "answer": "Online payments are excluded on page 2, and no hosting timeline is mentioned.",
                "spoken_summary": None,
                "approval_status": "Draft V1 only; no client approval recorded.",
                "missing_evidence": "No hosting deadline is stated in the PDF or approval records.",
                "cited_passages": [{"source_ref": "baseline_source", "passage_id": 2}],
                "cited_terms": [],
                "cited_approvals": [],
            }

        self.qa_answer_factory = make_answer
        res = await self.client.post(f"/api/contracts/{agreement_id}/ask", json={"question": "What is the hosting deadline?"})
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        doc_cite = next(c for c in body["citations"] if c["kind"] == "source")
        self.assertEqual(doc_cite["source_kind"], "pdf")
        self.assertEqual(doc_cite["page"], 2)
        self.assertIn("hosting deadline", body["missing_evidence"])

    async def test_rejects_hallucinated_passages_terms_approvals_and_empty_evidence(self):
        self.transcript = "Table booking please."
        note = (await self.client.post("/api/transcribe", files=recording())).json()
        note_id = note["note_id"]

        self.extract_items = [{"kind": "included", "text": "Table booking", "source_ids": [1]}]
        agr_res = await self.client.post("/api/contracts/structure", json={"text": "Table booking included."})
        self.assertEqual(agr_res.status_code, 200, agr_res.text)
        agreement_id = agr_res.json()["id"]

        # 1. Conversation mode citing an agreement term -> 502
        self.qa_answer_factory = lambda *_: {
            "answer": "Approved.",
            "spoken_summary": None,
            "approval_status": "No agreement.",
            "missing_evidence": None,
            "cited_passages": [],
            "cited_terms": [{"version": 1, "status": "approved", "term_id": "R1"}],
            "cited_approvals": [],
        }
        r1 = await self.client.post(f"/api/notes/{note_id}/ask", json={"question": "Approved?"})
        self.assertEqual(r1.status_code, 502)

        # 2. Unknown passage ID -> 502
        self.qa_answer_factory = lambda *_: {
            "answer": "Said yes.",
            "spoken_summary": None,
            "approval_status": "No agreement.",
            "missing_evidence": None,
            "cited_passages": [{"source_ref": f"note:{note_id}", "passage_id": 999}],
            "cited_terms": [],
            "cited_approvals": [],
        }
        r2 = await self.client.post(f"/api/notes/{note_id}/ask", json={"question": "What?"})
        self.assertEqual(r2.status_code, 502)

        # 3. Unknown term ID in agreement mode -> 502
        self.qa_answer_factory = lambda *_: {
            "answer": "Razorpay approved.",
            "spoken_summary": None,
            "approval_status": "Approved.",
            "missing_evidence": None,
            "cited_passages": [],
            "cited_terms": [{"version": 1, "status": "draft", "term_id": "R99"}],
            "cited_approvals": [],
        }
        r3 = await self.client.post(f"/api/contracts/{agreement_id}/ask", json={"question": "Razorpay?"})
        self.assertEqual(r3.status_code, 502)

        # 4. Unknown approval ref -> 502
        self.qa_answer_factory = lambda *_: {
            "answer": "Approved.",
            "spoken_summary": None,
            "approval_status": "Approved.",
            "missing_evidence": None,
            "cited_passages": [],
            "cited_terms": [],
            "cited_approvals": ["APR-V99-FAKE"],
        }
        r4 = await self.client.post(f"/api/contracts/{agreement_id}/ask", json={"question": "Approved?"})
        self.assertEqual(r4.status_code, 502)

        # 5. Zero citations AND empty missing_evidence in agreement mode -> 502
        self.qa_answer_factory = lambda *_: {
            "answer": "Yes.",
            "spoken_summary": None,
            "approval_status": "Draft only.",
            "missing_evidence": "   ",
            "cited_passages": [],
            "cited_terms": [],
            "cited_approvals": [],
        }
        r5 = await self.client.post(f"/api/contracts/{agreement_id}/ask", json={"question": "Yes?"})
        self.assertEqual(r5.status_code, 502)

        # 6. Truncated Qwen output -> 502
        self.qa_finish_reason = "length"
        self.qa_answer_factory = lambda *_: {
            "answer": "Partial",
            "spoken_summary": None,
            "approval_status": "Draft",
            "missing_evidence": "Cut off",
            "cited_passages": [],
            "cited_terms": [],
            "cited_approvals": [],
        }
        r6 = await self.client.post(f"/api/contracts/{agreement_id}/ask", json={"question": "Cut?"})
        self.assertEqual(r6.status_code, 502)
        self.qa_finish_reason = "stop"

    async def test_input_validation_and_missing_resources(self):
        agr = (await self.client.post("/api/contracts/create", files={"file": ("contract.pdf", make_pdf(), "application/pdf")})).json()
        pdf_id = agr["id"]
        note = (await self.client.post("/api/transcribe", files=recording())).json()
        note_id = note["note_id"]

        # Blank question / extra field -> 422
        self.assertEqual((await self.client.post(f"/api/notes/{note_id}/ask", json={"question": "   "})).status_code, 422)
        self.assertEqual((await self.client.post(f"/api/notes/{note_id}/ask", json={"question": "Hi", "extra": 1})).status_code, 422)

        # Non-voice agreement ID passed to /notes/{id}/ask -> 422
        self.assertEqual((await self.client.post(f"/api/notes/{pdf_id}/ask", json={"question": "Hi"})).status_code, 422)

        # Standalone voice note without agreement passed to /contracts/{id}/ask -> 404
        self.assertEqual((await self.client.post(f"/api/contracts/{note_id}/ask", json={"question": "Hi"})).status_code, 404)

        # Unknown IDs -> 404
        self.assertEqual((await self.client.post("/api/notes/nope/ask", json={"question": "Hi"})).status_code, 404)
        self.assertEqual((await self.client.post("/api/contracts/nope/ask", json={"question": "Hi"})).status_code, 404)

        # Missing ADAPTION_API_KEY -> 503
        with patch.dict(os.environ, {"ADAPTION_API_KEY": ""}):
            self.assertEqual((await self.client.post(f"/api/notes/{note_id}/ask", json={"question": "Hi"})).status_code, 503)

    async def test_replaced_comparison_note_evidence_survives_restart_in_db_mode(self):
        fake_db = FakePostgresStore()
        fake_s3 = FakeObjectStore()
        with patch.dict(
            os.environ,
            {
                "DATABASE_URL": "postgresql://direct",
                "DATABASE_URL_POOLED": "postgresql://pooled",
                "AWS_ENDPOINT_URL_S3": "https://s3.example.com",
                "AWS_ACCESS_KEY_ID": "ak",
                "AWS_SECRET_ACCESS_KEY": "sk",
                "S3_BUCKET": "bucket",
            },
        ), patch.object(db, "upsert_record", side_effect=fake_db.upsert_record), \
             patch.object(db, "confirm_record", side_effect=fake_db.confirm_record), \
             patch.object(db, "save_comparison", side_effect=fake_db.save_comparison), \
             patch.object(db, "list_versions", side_effect=fake_db.list_versions), \
             patch.object(db, "list_approvals", side_effect=fake_db.list_approvals), \
             patch.object(db, "list_agreement_notes", side_effect=fake_db.list_agreement_notes), \
             patch.object(db, "get_record", side_effect=fake_db.get_record), \
             patch.object(storage, "upload_audio", side_effect=fake_s3.upload_audio), \
             patch.object(storage, "download_audio", side_effect=fake_s3.download_audio), \
             patch.object(storage, "delete_object", side_effect=fake_s3.delete_object):

            agr = (await self.client.post("/api/contracts/structure", json={"text": "Table booking requires login. Online payments excluded."})).json()
            agreement_id = agr["id"]
            await self.client.post(f"/api/contracts/{agreement_id}/confirm", json={"revision": 1})

            self.transcript = "Razorpay ka kitna lagega?"
            self.compare_items = [
                {"operation": "question", "target_id": "R4", "kind": "outside", "text": "Razorpay cost?", "source_ids": [1]},
            ]
            d1 = (await self.client.post(f"/api/contracts/{agreement_id}/compare", files=recording())).json()
            note_a_id = d1["note"]["note_id"]

            self.transcript = "Add SMS alerts."
            self.compare_items = [
                {"operation": "add", "target_id": None, "kind": "included", "text": "SMS alerts", "source_ids": [1]},
            ]
            d2 = (await self.client.post(
                f"/api/contracts/{agreement_id}/compare",
                files=recording(),
                data={"replace_revision": "1"},
            )).json()
            note_b_id = d2["note"]["note_id"]

            # Simulate restart: clear RAM cache. Ask AI must still see BOTH note_a_id and note_b_id!
            records.clear()

            def make_answer(_schema, qa_input):
                refs = {s["source_ref"] for s in qa_input["sources"]}
                self.assertIn(f"note:{note_a_id}", refs)
                self.assertIn(f"note:{note_b_id}", refs)
                return {
                    "answer": "Earlier note asked about Razorpay cost; latest note added SMS alerts.",
                    "spoken_summary": "Razorpay pricing question in note A; SMS alerts in note B.",
                    "approval_status": "No formal client approval recorded.",
                    "missing_evidence": None,
                    "cited_passages": [
                        {"source_ref": f"note:{note_a_id}", "passage_id": 1},
                        {"source_ref": f"note:{note_b_id}", "passage_id": 1},
                    ],
                    "cited_terms": [],
                    "cited_approvals": ["NO-CLIENT-APPROVAL"],
                }

            self.qa_answer_factory = make_answer
            res = await self.client.post(
                f"/api/contracts/{agreement_id}/ask",
                json={"question": "What did the client say across all notes?"},
            )
            self.assertEqual(res.status_code, 200, res.text)
            spoken_ids = {c["note_id"] for c in res.json()["citations"] if c["kind"] == "spoken"}
            self.assertEqual(spoken_ids, {note_a_id, note_b_id})
