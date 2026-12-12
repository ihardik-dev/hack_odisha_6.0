import json
import os
import unittest
from unittest.mock import patch

import httpx
import pymupdf

from api.audio import BYTES_PER_SECOND, encode_wav
from api.contracts import records
from api.main import app, provider_client
from api.speech import STT_URL


def recording():
    return {"file": ("note.wav", encode_wav(bytes(BYTES_PER_SECOND)), "audio/wav")}


def make_pdf():
    with pymupdf.open() as doc:
        doc.new_page().insert_text((40, 80), "Table booking is included.")
        doc.new_page().insert_text((40, 80), "How much for WhatsApp?")
        return doc.tobytes()


class ContractTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        keys = patch.dict(os.environ, GNANI_API_KEY="test", ADAPTION_API_KEY="test")
        keys.start()
        self.addCleanup(keys.stop)
        self.addCleanup(records.clear)
        self.calls = []
        self.text = "Table booking is included. How much for WhatsApp?"
        self.items = [
            {"kind": "included", "text": "Table booking", "source_ids": [1]},
            {"kind": "outside", "text": "WhatsApp price enquiry", "source_ids": [2]},
        ]

        def respond(request):
            self.calls.append(request)
            if str(request.url) == STT_URL:
                return httpx.Response(200, json={"transcript": self.text})
            content = json.dumps({"items": self.items})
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

    async def test_sources_produce_equivalent_drafts(self):
        pdf = {"file": ("contract.pdf", make_pdf(), "application/pdf")}
        preview = await self.client.post("/api/contracts/extract", files=pdf)
        self.assertEqual([p["page"] for p in preview.json()["passages"]], [1, 2])
        self.assertFalse(self.calls)
        for kind, args in [
            ("pdf", {"files": pdf}),
            ("manual", {"data": {"text": self.text}}),
            ("voice", {"files": recording()}),
        ]:
            result = await self.client.post("/api/contracts/create", **args)
            self.assertEqual(result.status_code, 200, result.text)
            draft = result.json()
            self.assertEqual(draft["source"]["kind"], kind)
            self.assertEqual(draft["status"], "draft")
            self.assertEqual(draft["version"], 1)
            self.assertEqual([t["id"] for t in draft["terms"]], ["R1"])
            self.assertEqual(draft["outside_agreement"][0]["source_ids"], [2])

    async def test_reuse_transcript_without_second_upload(self):
        result = await self.client.post("/api/transcribe", files=recording())
        key = result.json()["note_id"]
        audio = await self.client.get(f"/api/notes/{key}/audio")
        self.assertTrue(audio.content.startswith(b"RIFF"))
        for _ in range(2):
            response = await self.client.post("/api/contracts/create", data={"note_id": key})
            self.assertEqual(response.json()["source"]["transcript"]["transcript"], self.text)
        self.assertEqual(len(self.calls), 2)
        self.assertIn(self.text.split(".")[0], json.loads(self.calls[1].content)["messages"][1]["content"])

    async def test_review_is_atomic_and_confirmation_freezes_revision(self):
        response = await self.client.post("/api/contracts/structure", json={"text": self.text})
        draft = response.json()
        path = "/api/contracts/" + draft["id"]
        change = {"revision": 1, "remove": ["R2"], "upsert": [
            {"id": "R1", "kind": "included", "text": "Reserve a table", "source_ids": [1]},
            {"kind": "condition", "text": "Subject to availability", "source_ids": [99]},
        ]}
        self.assertEqual((await self.client.patch(path, json=change)).status_code, 422)
        self.assertEqual((await self.client.get(path)).json(), draft)
        change["upsert"][1]["source_ids"] = [1]
        updated = (await self.client.patch(path, json=change)).json()
        self.assertEqual([t["id"] for t in updated["terms"]], ["R1", "R3"])
        self.assertFalse(updated["outside_agreement"])
        self.assertEqual(updated["revision"], 2)
        confirm = path + "/confirm"
        self.assertEqual((await self.client.post(confirm, json={"revision": 1})).status_code, 409)
        for _ in range(2):
            result = await self.client.post(confirm, json={"revision": 2})
            self.assertEqual(result.json()["status"], "confirmed")
            self.assertEqual(result.json()["version"], 1)
        result = await self.client.patch(path, json={"revision": 2, "remove": ["R1"]})
        self.assertEqual(result.status_code, 409)

    async def test_invalid_sources_and_ambiguous_inputs(self):
        for args in [
            {}, {"data": {"text": "   "}},
            {"data": {"text": self.text}, "files": recording()},
            {"files": {"file": ("invalid.pdf", b"%PDF-broken")}},
        ]:
            response = await self.client.post("/api/contracts/create", **args)
            self.assertEqual(response.status_code, 422)
        self.assertFalse(self.calls)

    async def test_unreadable_pdf_pages_require_manual_review(self):
        with pymupdf.open() as doc:
            doc.new_page().insert_text((30, 40), "Table booking")
            page = doc.new_page()
            page.insert_image(page.rect, pixmap=doc[0].get_pixmap())
            scanned = doc.tobytes()
            locked = doc.tobytes(
                encryption=pymupdf.PDF_ENCRYPT_AES_256, owner_pw="owner", user_pw="test",
            )
        for content in (scanned, locked):
            response = await self.client.post(
                "/api/contracts/create", files={"file": ("contract.pdf", content)},
            )
            self.assertEqual(response.status_code, 422)
        self.assertFalse(self.calls)

    async def test_unsupported_evidence_and_casual_conversation(self):
        self.items[0]["source_ids"] = [100]
        path = "/api/contracts/structure"
        self.assertEqual((await self.client.post(path, json={"text": self.text})).status_code, 502)
        self.items.pop(0)
        result = await self.client.post(path, json={"text": self.text})
        response = await self.client.post(
            f"/api/contracts/{result.json()['id']}/confirm", json={"revision": 1},
        )
        self.assertEqual(response.status_code, 422)

    async def test_list_agreements_excludes_notes_orders_latest_and_validates_limit(self):
        # Standalone conversation note without an agreement must not appear in /api/contracts
        note_res = await self.client.post("/api/transcribe", files=recording())
        self.assertEqual(note_res.status_code, 200)

        first = (await self.client.post("/api/contracts/create", data={"text": self.text})).json()
        second = (await self.client.post("/api/contracts/create", data={"text": self.text})).json()
        await self.client.post(f"/api/contracts/{second['id']}/confirm", json={"revision": 1})
        await self.client.post(
            f"/api/contracts/{second['id']}/approve",
            json={"version": 1, "revision": 1, "decision": "approved"},
        )

        listed = await self.client.get("/api/contracts")
        self.assertEqual(listed.status_code, 200)
        items = listed.json()
        self.assertEqual([item["id"] for item in items], [second["id"], first["id"]])
        self.assertNotIn(note_res.json()["note_id"], [item["id"] for item in items])
        self.assertEqual(items[0]["approved_version"], 1)
        self.assertEqual(items[0]["status"], "confirmed")
        self.assertEqual(items[1]["approved_version"], None)
        self.assertEqual(items[1]["status"], "draft")
        self.assertGreaterEqual(items[0]["term_count"], 1)
        self.assertTrue(items[0]["preview"])

        # Limit bounds & clamping
        self.assertEqual((await self.client.get("/api/contracts?limit=0")).status_code, 422)
        self.assertEqual((await self.client.get("/api/contracts?limit=101")).status_code, 422)
        limited = await self.client.get("/api/contracts?limit=1")
        self.assertEqual(limited.status_code, 200)
        self.assertEqual([item["id"] for item in limited.json()], [second["id"]])

    async def test_delete_agreement_removes_record_and_rejects_notes_or_missing_ids(self):
        note_res = await self.client.post("/api/transcribe", files=recording())
        note_id = note_res.json()["note_id"]

        # Deleting a missing ID or a conversation-only note must fail with 404
        self.assertEqual((await self.client.delete("/api/contracts/does-not-exist")).status_code, 404)
        self.assertEqual((await self.client.delete(f"/api/contracts/{note_id}")).status_code, 404)
        self.assertEqual((await self.client.get(f"/api/notes/{note_id}/audio")).status_code, 200)

        created = (await self.client.post("/api/contracts/create", data={"text": self.text})).json()
        share_res = await self.client.post(f"/api/contracts/{created['id']}/share", json={"version": 1})
        self.assertEqual(share_res.status_code, 200)
        token = share_res.json()["token"]

        deleted = await self.client.delete(f"/api/contracts/{created['id']}")
        self.assertEqual(deleted.status_code, 204)
        self.assertEqual((await self.client.delete(f"/api/contracts/{created['id']}")).status_code, 404)
        self.assertEqual((await self.client.get(f"/api/contracts/{created['id']}")).status_code, 404)
        self.assertEqual((await self.client.get(f"/api/share/{token}")).status_code, 404)
        self.assertEqual((await self.client.get("/api/contracts")).json(), [])
