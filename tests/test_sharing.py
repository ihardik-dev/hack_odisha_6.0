import json
import os
import unittest
from copy import deepcopy
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

import httpx
import pymupdf

from api import db, storage
from api.audio import BYTES_PER_SECOND, encode_wav
from api.contracts import records
from api.main import app, provider_client
from api.pdf import build_agreement_pdf
from api.sharing import AgreementVersion, SharedTerm
from api.speech import STT_URL
from tests.test_persistence import FakeObjectStore, FakePostgresStore


def recording():
    return {"file": ("note.wav", encode_wav(bytes(BYTES_PER_SECOND)), "audio/wav")}


def pdf_text(pdf_bytes: bytes) -> str:
    flags = pymupdf.TEXTFLAGS_TEXT & ~pymupdf.TEXT_PRESERVE_LIGATURES
    with pymupdf.open(stream=pdf_bytes, filetype="pdf") as doc:
        return "\n".join(page.get_text("text", flags=flags) for page in doc)


class FakePhase7Store(FakePostgresStore):
    """Extends FakePostgresStore with share_links and locked approve_version semantics."""

    def __init__(self):
        super().__init__()
        self.share_links: dict[str, dict] = {}
        self.next_apr_id = 1

    def approve_version(
        self,
        agreement_id: str,
        target_version: int,
        expected_revision: int,
        draft_key: str,
        snapshot_json: dict,
        decision: str = "approved",
        channel: str = "direct",
    ) -> tuple[dict, dict]:
        rec = self.rows.get(agreement_id)
        if rec is None or rec["agreement_json"] is None:
            raise LookupError("Agreement not found.")

        ver_rows = self.list_versions(agreement_id)
        apr_rows = self.list_approvals(agreement_id)
        approved_rows = [r for r in ver_rows if r["status"] == "approved"]
        latest_approved = max((int(r["version"]) for r in approved_rows), default=0)
        apr_by_ver = {int(a["version"]): a for a in apr_rows}

        for row in approved_rows:
            snap = row.get("snapshot_json") or {}
            if snap.get("draft_key") == draft_key:
                if int(row["version"]) == latest_approved and int(row["version"]) == target_version:
                    return deepcopy(row), deepcopy(apr_by_ver[int(row["version"])])
                raise db.ConflictError("An older draft cannot overwrite a newer approval.")

        if target_version <= latest_approved:
            raise db.ConflictError("An older draft cannot overwrite a newer approval.")

        live_agr = rec["agreement_json"]
        live_comp = rec["comparison_json"]
        if target_version == 1:
            if int(live_agr.get("revision") or 1) != expected_revision:
                raise db.ConflictError("The draft changed. Reload the latest version before approving.")
        else:
            if (
                not live_comp
                or int(live_comp.get("base_version") or 0) + 1 != target_version
                or int(live_comp.get("revision") or 0) != expected_revision
            ):
                raise db.ConflictError("The draft changed. Reload the latest version before approving.")

        now = datetime.now(timezone.utc).isoformat()
        ver_row = {
            "version": target_version,
            "status": "approved",
            "snapshot_json": deepcopy(snapshot_json),
            "created_at": now,
        }
        self.versions[(agreement_id, target_version)] = ver_row

        if target_version == 1 and live_agr.get("status") == "draft":
            live_agr["status"] = "confirmed"

        apr_row = {
            "id": self.next_apr_id,
            "version": target_version,
            "decision": decision,
            "channel": channel,
            "draft_key": draft_key,
            "recorded_at": now,
        }
        self.next_apr_id += 1
        aprs = self.approvals.setdefault(agreement_id, [])
        aprs = [a for a in aprs if not (a["version"] == target_version and a["decision"] == decision)]
        aprs.append(apr_row)
        self.approvals[agreement_id] = aprs
        return deepcopy(ver_row), deepcopy(apr_row)

    def save_share_link(
        self,
        token: str,
        agreement_id: str,
        version: int,
        revision: int,
        status: str,
        draft_key: str,
        snapshot_json: dict,
    ) -> None:
        self.share_links[token] = {
            "token": token,
            "agreement_id": agreement_id,
            "version": version,
            "revision": revision,
            "status": status,
            "draft_key": draft_key,
            "snapshot_json": deepcopy(snapshot_json),
            "created_at": datetime.now(timezone.utc).isoformat(),
        }

    def get_share_link(self, token: str) -> dict | None:
        row = self.share_links.get(token)
        return deepcopy(row) if row else None


class SharingAndApprovalAdversarialTests(unittest.IsolatedAsyncioTestCase):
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
        self.extract_items = [
            {"kind": "included", "text": "Table booking", "source_ids": [1]},
            {"kind": "included", "text": "Mandatory login", "source_ids": [1]},
            {"kind": "included", "text": "Email confirmations", "source_ids": [1]},
            {"kind": "excluded", "text": "Online payments", "source_ids": [2]},
        ]
        self.compare_items = [
            {"operation": "modify", "target_id": "R2", "kind": "included", "text": "Guest booking without login", "source_ids": [1]},
            {"operation": "add", "target_id": None, "kind": "included", "text": "WhatsApp confirmations", "source_ids": [2]},
            {"operation": "question", "target_id": "R4", "kind": "outside", "text": "Razorpay pricing enquiry", "source_ids": [3]},
            {"operation": "deferred", "target_id": "R4", "kind": "outside", "text": "Defer payment integration", "source_ids": [4]},
        ]

        def respond(request):
            if str(request.url) == STT_URL:
                return httpx.Response(200, json={"transcript": self.transcript})
            body = json.loads(request.content.decode())
            schema_name = body["response_format"]["json_schema"]["name"]
            items = self.extract_items if schema_name == "agreement" else self.compare_items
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

    async def _create_cafe_v2_draft(self):
        agr = (await self.client.post(
            "/api/contracts/structure",
            json={"text": "Table booking with mandatory login and email confirmations. Online payments excluded."},
        )).json()
        aid = agr["id"]
        await self.client.post(f"/api/contracts/{aid}/confirm", json={"revision": 1})
        await self.client.post(f"/api/contracts/{aid}/compare", files=recording())
        return aid

    async def test_demo_acceptance_share_pdf_and_idempotent_approval(self):
        aid = await self._create_cafe_v2_draft()

        # 1. Downloading draft PDF and sharing/opening link must NEVER count as approval or leak outside chatter/audio.
        draft_pdf_res = await self.client.get(f"/api/contracts/{aid}/pdf")
        self.assertEqual(draft_pdf_res.status_code, 200)
        self.assertEqual(draft_pdf_res.headers["content-type"], "application/pdf")
        draft_text = pdf_text(draft_pdf_res.content)
        self.assertIn("DRAFT — VERSION 2", draft_text)
        self.assertIn("Guest booking without login", draft_text)
        self.assertIn("WhatsApp confirmations", draft_text)
        self.assertNotIn("Razorpay", draft_text)
        self.assertNotIn("Defer payment", draft_text)
        self.assertNotIn("/audio", draft_text)

        share = (await self.client.post(f"/api/contracts/{aid}/share")).json()
        token = share["token"]
        self.assertEqual(share["version_view"]["status"], "draft")
        self.assertEqual(share["version_view"]["version"], 2)
        self.assertNotIn("Razorpay", json.dumps(share))
        self.assertNotIn("source_ids", json.dumps(share))

        opened = await self.client.get(f"/api/share/{token}")
        self.assertEqual(opened.status_code, 200)
        shared_pdf = await self.client.get(f"/api/share/{token}/pdf")
        self.assertEqual(shared_pdf.status_code, 200)
        self.assertIn("DRAFT — VERSION 2", pdf_text(shared_pdf.content))

        hist_before = (await self.client.get(f"/api/contracts/{aid}/versions")).json()
        self.assertEqual(hist_before["approvals"], [])
        self.assertIsNone(hist_before["latest_approved_version"])

        # 2. Client approves V2 via share link; repeated approval creates ONLY ONE version.
        for _ in range(3):
            ap = await self.client.post(f"/api/share/{token}/approve")
            self.assertEqual(ap.status_code, 200, ap.text)
            ap_json = ap.json()
            self.assertEqual(ap_json["version"], 2)
            self.assertEqual(ap_json["status"], "approved")
            self.assertEqual(ap_json["approval"]["channel"], "link")
            self.assertIn("cannot" if False else "not verified", ap_json["approval"]["verification_note"])

        # Repeat direct approval with same version/revision is also idempotent.
        ap_direct = await self.client.post(f"/api/contracts/{aid}/approve", json={"version": 2, "revision": 1})
        self.assertEqual(ap_direct.status_code, 200)
        self.assertEqual(ap_direct.json()["version"], 2)

        hist_after = (await self.client.get(f"/api/contracts/{aid}/versions")).json()
        self.assertEqual([v["version"] for v in hist_after["versions"]], [1, 2])
        self.assertEqual([v["status"] for v in hist_after["versions"]], ["confirmed", "approved"])
        self.assertEqual(len(hist_after["approvals"]), 1)

        # V1 remains accessible and clearly labeled as Confirmed Baseline (not approved).
        v1_pdf = pdf_text((await self.client.get(f"/api/contracts/{aid}/pdf?version=1")).content)
        self.assertIn("CONFIRMED BASELINE — VERSION 1", v1_pdf)
        self.assertIn("Mandatory login", v1_pdf)

        v2_pdf = pdf_text((await self.client.get(f"/api/contracts/{aid}/pdf?version=2")).content)
        self.assertIn("APPROVED AGREEMENT — VERSION 2", v2_pdf)
        self.assertIn("Guest booking without login", v2_pdf)
        self.assertIn("not verified", v2_pdf)

        # Viewing the V2 share link now reflects its approved state cleanly.
        reopened = (await self.client.get(f"/api/share/{token}")).json()
        self.assertFalse(reopened["superseded"])
        self.assertEqual(reopened["version_view"]["status"], "approved")

    async def test_stale_draft_and_older_version_cannot_overwrite_newer_approval(self):
        aid = await self._create_cafe_v2_draft()

        # Share V1 AND V2 draft (rev 1) before edits/approvals.
        v1_share = (await self.client.post(f"/api/contracts/{aid}/share", json={"version": 1})).json()
        v2_share_rev1 = (await self.client.post(f"/api/contracts/{aid}/share")).json()

        # Freelancer edits V2 diff (bumps diff revision from 1 -> 2).
        await self.client.patch(
            f"/api/contracts/{aid}/diff",
            json={"revision": 1, "changes": [{"id": "R2", "action": "edit", "text": "Guest booking only"}]},
        )

        # Stale V2 share link (rev 1) MUST be rejected with 409 Conflict!
        stale_view = (await self.client.get(f"/api/share/{v2_share_rev1['token']}")).json()
        self.assertTrue(stale_view["superseded"])
        stale_approve = await self.client.post(f"/api/share/{v2_share_rev1['token']}/approve")
        self.assertEqual(stale_approve.status_code, 409)

        # Direct approval with stale revision=1 MUST also fail with 409.
        self.assertEqual(
            (await self.client.post(f"/api/contracts/{aid}/approve", json={"version": 2, "revision": 1})).status_code,
            409,
        )

        # Approve V2 at current revision=2.
        v2_ok = await self.client.post(f"/api/contracts/{aid}/approve", json={"version": 2, "revision": 2})
        self.assertEqual(v2_ok.status_code, 200, v2_ok.text)
        self.assertEqual(v2_ok.json()["terms"][1]["text"], "Guest booking only")

        # Post-approval lockouts: cannot edit old V1->V2 diff or view /draft as unapproved.
        self.assertEqual(
            (await self.client.patch(
                f"/api/contracts/{aid}/diff",
                json={"revision": 2, "changes": [{"id": "R2", "action": "dismiss"}]},
            )).status_code,
            409,
        )
        self.assertEqual((await self.client.get(f"/api/contracts/{aid}/draft")).status_code, 409)

        # Older V1 share link or direct V1 approval MUST be rejected (409) now that V2 is approved.
        self.assertEqual((await self.client.post(f"/api/share/{v1_share['token']}/approve")).status_code, 409)
        self.assertEqual(
            (await self.client.post(f"/api/contracts/{aid}/approve", json={"version": 1, "revision": 1})).status_code,
            409,
        )

        # Now upload a 3rd voice note — MUST compare against V2 (not V1!) and produce V3 with non-colliding R6+.
        self.transcript = "Add invoice PDF too."
        self.compare_items = [
            {"operation": "add", "target_id": None, "kind": "included", "text": "Invoice PDF export", "source_ids": [1]},
        ]
        diff3 = await self.client.post(f"/api/contracts/{aid}/compare", files=recording())
        self.assertEqual(diff3.status_code, 200, diff3.text)
        self.assertEqual(diff3.json()["base_version"], 2)
        new_row = next(r for r in diff3.json()["rows"] if r["operation"] == "add")
        self.assertEqual(new_row["id"], "R6")

        # Approve V3 via share link.
        v2_share_rev2 = (await self.client.post(f"/api/contracts/{aid}/share", json={"version": 2})).json()
        v3_share = (await self.client.post(f"/api/contracts/{aid}/share")).json()
        v3_ap = await self.client.post(f"/api/share/{v3_share['token']}/approve")
        self.assertEqual(v3_ap.status_code, 200)
        self.assertEqual(v3_ap.json()["version"], 3)

        # Even an already-approved V2 share link cannot re-approve once V3 is approved!
        self.assertEqual((await self.client.post(f"/api/share/{v2_share_rev2['token']}/approve")).status_code, 409)
        self.assertTrue((await self.client.get(f"/api/share/{v2_share_rev2['token']}")).json()["superseded"])

        # All three versions remain preserved in history.
        hist = (await self.client.get(f"/api/contracts/{aid}/versions")).json()
        self.assertEqual([(v["version"], v["status"]) for v in hist["versions"]], [
            (1, "confirmed"), (2, "approved"), (3, "approved"),
        ])

    async def test_replacing_comparison_note_invalidates_previous_share_link_even_same_revision(self):
        aid = await self._create_cafe_v2_draft()
        share_note_a = (await self.client.post(f"/api/contracts/{aid}/share")).json()

        # Replace comparison with a completely different note (draft_key changes!).
        self.transcript = "Add dark mode."
        self.compare_items = [
            {"operation": "add", "target_id": None, "kind": "included", "text": "Dark mode", "source_ids": [1]},
        ]
        r = await self.client.post(
            f"/api/contracts/{aid}/compare",
            files=recording(),
            data={"replace_revision": "1"},
        )
        self.assertEqual(r.status_code, 200)

        self.assertTrue((await self.client.get(f"/api/share/{share_note_a['token']}")).json()["superseded"])
        self.assertEqual((await self.client.post(f"/api/share/{share_note_a['token']}/approve")).status_code, 409)

    async def test_direct_v1_approval_freezes_draft_from_later_patch(self):
        agr = (await self.client.post(
            "/api/contracts/structure",
            json={"text": "Table booking included. Online payments excluded."},
        )).json()
        aid = agr["id"]
        share_v1 = (await self.client.post(f"/api/contracts/{aid}/share")).json()
        self.assertEqual(share_v1["version_view"]["status"], "draft")

        # Edit V1 (revision 1 -> 2): old share_v1 must be rejected (409).
        await self.client.patch(
            f"/api/contracts/{aid}",
            json={"revision": 1, "upsert": [{"id": "R1", "kind": "included", "text": "Table booking updated", "source_ids": [1]}]},
        )
        self.assertEqual((await self.client.post(f"/api/share/{share_v1['token']}/approve")).status_code, 409)

        # Approve V1 at revision 2.
        ap = await self.client.post(f"/api/contracts/{aid}/approve", json={"version": 1, "revision": 2})
        self.assertEqual(ap.status_code, 200, ap.text)
        self.assertEqual(ap.json()["status"], "approved")

        # Once V1 is approved, freelancer can no longer PATCH V1 directly!
        patch_after = await self.client.patch(
            f"/api/contracts/{aid}",
            json={"revision": 2, "upsert": [{"id": "R1", "kind": "included", "text": "Sneaky edit", "source_ids": [1]}]},
        )
        self.assertEqual(patch_after.status_code, 409)

    async def test_exclusion_reversal_stays_excluded_until_accepted(self):
        self.compare_items = [
            {"operation": "include", "target_id": "R4", "kind": "included", "text": "Enable online payments", "source_ids": [1]},
        ]
        aid = await self._create_cafe_v2_draft()
        # Approve without explicitly accepting the exclusion reversal -> V2 must keep Online payments EXCLUDED!
        ap = (await self.client.post(f"/api/contracts/{aid}/approve", json={"version": 2, "revision": 1})).json()
        r4 = next(t for t in ap["terms"] if t["id"] == "R4")
        self.assertEqual(r4["kind"], "excluded")
        self.assertEqual(r4["text"], "Online payments")

    async def test_pdf_handles_html_injection_long_tokens_unicode_and_multipage(self):
        long_word = "X" * 500
        terms = [
            SharedTerm(id="R1", kind="included", text=f"{long_word} <script>alert(1)</script> & <= 500 ₹15,000"),
        ] + [
            SharedTerm(id=f"R{i}", kind="included", text=f"Requirement clause number {i} for café scope.")
            for i in range(2, 125)
        ]
        view = AgreementVersion(
            agreement_id="agr_stress",
            version=2,
            revision=3,
            status="approved",
            label="V2 Approved",
            terms=terms,
        )
        pdf_bytes = build_agreement_pdf(view)
        with pymupdf.open(stream=pdf_bytes, filetype="pdf") as doc:
            self.assertGreater(doc.page_count, 1)
            extracted = "\n".join(page.get_text("text") for page in doc)
        self.assertEqual(extracted.count("X"), 500)
        self.assertIn("<script>alert(1)</script>", extracted)
        self.assertIn("₹15,000", extracted)
        self.assertIn("Requirement clause number 124", extracted)

    async def test_db_persistence_survives_restart_for_versions_shares_and_approvals(self):
        fake_db = FakePhase7Store()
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
             patch.object(db, "approve_version", side_effect=fake_db.approve_version), \
             patch.object(db, "save_share_link", side_effect=fake_db.save_share_link), \
             patch.object(db, "get_share_link", side_effect=fake_db.get_share_link), \
             patch.object(storage, "upload_audio", side_effect=fake_s3.upload_audio), \
             patch.object(storage, "download_audio", side_effect=fake_s3.download_audio), \
             patch.object(storage, "delete_object", side_effect=fake_s3.delete_object):

            aid = await self._create_cafe_v2_draft()
            share = (await self.client.post(f"/api/contracts/{aid}/share")).json()
            token = share["token"]

            # Simulate restart BEFORE approval.
            records.clear()
            ap = await self.client.post(f"/api/share/{token}/approve")
            self.assertEqual(ap.status_code, 200, ap.text)
            self.assertEqual(ap.json()["version"], 2)

            # Simulate restart AFTER approval.
            records.clear()
            hist = (await self.client.get(f"/api/contracts/{aid}/versions")).json()
            self.assertEqual([(v["version"], v["status"]) for v in hist["versions"]], [
                (1, "confirmed"), (2, "approved"),
            ])
            shared = (await self.client.get(f"/api/share/{token}")).json()
            self.assertEqual(shared["version_view"]["status"], "approved")
            shared_pdf = await self.client.get(f"/api/share/{token}/pdf")
            self.assertEqual(shared_pdf.status_code, 200)
            self.assertIn("APPROVED AGREEMENT — VERSION 2", pdf_text(shared_pdf.content))

    async def test_error_codes_for_missing_and_invalid_requests(self):
        note = (await self.client.post("/api/transcribe", files=recording())).json()
        nid = note["note_id"]

        # Voice note without an agreement -> 404 on all version/share/pdf/approve routes.
        self.assertEqual((await self.client.get(f"/api/contracts/{nid}/versions")).status_code, 404)
        self.assertEqual((await self.client.get(f"/api/contracts/{nid}/pdf")).status_code, 404)
        self.assertEqual((await self.client.post(f"/api/contracts/{nid}/share")).status_code, 404)
        self.assertEqual((await self.client.post(f"/api/contracts/{nid}/approve", json={"version": 1, "revision": 1})).status_code, 404)

        # Bad share tokens -> 404.
        self.assertEqual((await self.client.get("/api/share/missing_tok")).status_code, 404)
        self.assertEqual((await self.client.get("/api/share/missing_tok/pdf")).status_code, 404)
        self.assertEqual((await self.client.post("/api/share/missing_tok/approve")).status_code, 404)

        aid = await self._create_cafe_v2_draft()
        self.assertEqual((await self.client.get(f"/api/contracts/{aid}/versions/99")).status_code, 404)
        self.assertEqual((await self.client.get(f"/api/contracts/{aid}/versions/0")).status_code, 422)
        self.assertEqual((await self.client.get(f"/api/contracts/{aid}/pdf?version=99")).status_code, 404)
        self.assertEqual((await self.client.get(f"/api/contracts/{aid}/pdf?version=0")).status_code, 422)
        self.assertEqual((await self.client.post(f"/api/contracts/{aid}/share", json={"version": 99})).status_code, 404)
        self.assertEqual((await self.client.post(f"/api/contracts/{aid}/share", json={"extra": 1})).status_code, 422)
        self.assertEqual((await self.client.post(f"/api/contracts/{aid}/approve", json={"version": 2, "revision": 1, "extra": 1})).status_code, 422)


class DbApproveTransactionUnitTests(unittest.TestCase):
    def test_db_approve_version_locks_row_and_rejects_stale_or_older_drafts(self):
        def make_conn(rec, ver_rows, apr_rows, saved_ver=None, saved_apr=None):
            conn = MagicMock()
            conn.__enter__.return_value = conn
            conn.transaction.return_value.__enter__.return_value = None

            def exec_side_effect(sql, params=None):
                res = MagicMock()
                if "FOR UPDATE" in sql:
                    res.fetchone.return_value = rec
                elif "FROM agreement_versions" in sql:
                    res.fetchall.return_value = ver_rows
                elif "FROM approval_records" in sql:
                    res.fetchall.return_value = apr_rows
                elif "INSERT INTO agreement_versions" in sql or "UPDATE agreement_versions" in sql:
                    res.fetchone.return_value = saved_ver
                elif "INSERT INTO approval_records" in sql:
                    res.fetchone.return_value = saved_apr
                return res

            conn.execute.side_effect = exec_side_effect
            return conn

        with patch.dict(os.environ, {"DATABASE_URL_POOLED": "postgresql://pooled"}, clear=True):
            # 1. Stale draft_key when newer V3 already approved -> ConflictError
            conn1 = make_conn(
                rec={"id": "a1", "agreement_json": {"revision": 1, "status": "confirmed"}, "comparison_json": None},
                ver_rows=[
                    {"version": 2, "status": "approved", "snapshot_json": {"draft_key": "dk2"}, "created_at": "t2"},
                    {"version": 3, "status": "approved", "snapshot_json": {"draft_key": "dk3"}, "created_at": "t3"},
                ],
                apr_rows=[
                    {"id": 1, "version": 2, "decision": "approved", "channel": "link", "draft_key": "dk2", "recorded_at": "t2"},
                    {"id": 2, "version": 3, "decision": "approved", "channel": "link", "draft_key": "dk3", "recorded_at": "t3"},
                ],
            )
            with patch("api.db.psycopg.connect", return_value=conn1):
                with self.assertRaises(db.ConflictError):
                    db.approve_version("a1", 2, 1, "dk2", {"draft_key": "dk2"})

            # 2. Idempotent repeat on latest V3 -> returns existing without writing
            conn2 = make_conn(
                rec={"id": "a1", "agreement_json": {"revision": 1, "status": "confirmed"}, "comparison_json": None},
                ver_rows=[
                    {"version": 3, "status": "approved", "snapshot_json": {"draft_key": "dk3"}, "created_at": "t3"},
                ],
                apr_rows=[
                    {"id": 2, "version": 3, "decision": "approved", "channel": "link", "draft_key": "dk3", "recorded_at": "t3"},
                ],
            )
            with patch("api.db.psycopg.connect", return_value=conn2):
                ver, apr = db.approve_version("a1", 3, 1, "dk3", {"draft_key": "dk3"})
                self.assertEqual(ver["version"], 3)
                self.assertEqual(apr["id"], 2)
                self.assertEqual(conn2.execute.call_count, 3)

            # 3. Live comparison_json revision mismatch inside lock -> ConflictError
            conn3 = make_conn(
                rec={"id": "a1", "agreement_json": {"revision": 1, "status": "confirmed"}, "comparison_json": {"base_version": 1, "revision": 2}},
                ver_rows=[{"version": 1, "status": "confirmed", "snapshot_json": {}, "created_at": "t1"}],
                apr_rows=[],
            )
            with patch("api.db.psycopg.connect", return_value=conn3):
                with self.assertRaises(db.ConflictError):
                    db.approve_version("a1", 2, 1, "dk_old", {"draft_key": "dk_old"})


class VersionCommitDiffTests(unittest.IsolatedAsyncioTestCase):
    """Adversarial tests ensuring GitHub-commit-style diffs persist after approval across V1 -> V2 -> V3."""

    async def asyncSetUp(self):
        keys = patch.dict(os.environ, GNANI_API_KEY="test", ADAPTION_API_KEY="test")
        keys.start()
        self.addCleanup(keys.stop)
        self.addCleanup(records.clear)

    async def test_approved_versions_preserve_exact_commit_diffs_across_v1_v2_v3(self):
        from api.sharing import diff_version_terms

        # Reordering without text/kind changes must yield 0 adds, modifies, or removes.
        v_a = [
            SharedTerm(id="R1", kind="included", text="Login required"),
            SharedTerm(id="R2", kind="excluded", text="Online payments"),
        ]
        v_b = [
            SharedTerm(id="R2", kind="excluded", text="Online payments"),
            SharedTerm(id="R1", kind="included", text="Login required"),
        ]
        reordered = diff_version_terms(v_a, v_b, 1)
        self.assertEqual((reordered.added_count, reordered.modified_count, reordered.removed_count), (0, 0, 0))
        self.assertEqual(reordered.unchanged_count, 2)

        def create_v1_mock():
            async def transport_handler(request: httpx.Request) -> httpx.Response:
                body = json.loads(request.content)
                prompt_text = body["messages"][0]["content"]
                if "Compare a confirmed agreement" in prompt_text:
                    if "Switch payments to UPI" in json.dumps(body):
                        return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps({
                            "items": [
                                {"operation": "include", "target_id": "R2", "kind": "included", "text": "UPI payments enabled", "source_ids": [1]},
                                {"operation": "remove", "target_id": "R3", "kind": "financial", "text": "Drop old fee", "source_ids": [1]},
                                {"operation": "add", "target_id": None, "kind": "deadline", "text": "Launch Jan 15", "source_ids": [1]},
                                {"operation": "question", "target_id": None, "kind": "outside", "text": "Private Razorpay question", "source_ids": [1]},
                            ]
                        })}}]})
                    return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps({
                        "items": [
                            {"operation": "modify", "target_id": "R4", "kind": "deadline", "text": "Launch Jan 20", "source_ids": [1]},
                        ]
                    })}}]})
                return httpx.Response(200, json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps({
                    "items": [
                        {"kind": "included", "text": "Table booking", "source_ids": [1]},
                        {"kind": "excluded", "text": "Online payments", "source_ids": [1]},
                        {"kind": "financial", "text": "Fee INR 10000", "source_ids": [1]},
                    ]
                })}}]})
            return httpx.AsyncClient(transport=httpx.MockTransport(transport_handler))

        async def mock_provider_client():
            async with create_v1_mock() as client:
                yield client

        app.dependency_overrides[provider_client] = mock_provider_client
        self.addCleanup(app.dependency_overrides.pop, provider_client)

        store = FakePhase7Store()
        with (
            patch("api.db.db_enabled", return_value=True),
            patch("api.db.upsert_record", side_effect=store.upsert_record),
            patch("api.db.confirm_record", side_effect=store.confirm_record),
            patch("api.db.save_comparison", side_effect=store.save_comparison),
            patch("api.db.list_agreement_notes", side_effect=store.list_agreement_notes),
            patch("api.db.get_record", side_effect=store.get_record),
            patch("api.db.list_versions", side_effect=store.list_versions),
            patch("api.db.list_approvals", side_effect=store.list_approvals),
            patch("api.db.approve_version", side_effect=store.approve_version),
            patch("api.db.save_share_link", side_effect=store.save_share_link),
            patch("api.db.get_share_link", side_effect=store.get_share_link),
        ):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as api_client:
                created_res = await api_client.post("/api/contracts/create", data={"text": "Table booking. Online payments excluded. Fee INR 10000."})
                self.assertEqual(created_res.status_code, 200, created_res.text)
                created = created_res.json()
                aid = created["id"]
                await api_client.post(f"/api/contracts/{aid}/confirm", json={"revision": created["revision"]})

                # Compare & inline-edit before approving V2
                v2_diff = (await api_client.post(f"/api/contracts/{aid}/compare", data={"text": "Switch payments to UPI, drop fee, launch Jan 15."})).json()
                await api_client.patch(
                    f"/api/contracts/{aid}/diff",
                    json={"revision": v2_diff["revision"], "changes": [{"id": "R2", "action": "edit", "text": "UPI instant payments enabled", "kind": "included"}]},
                )
                share_v2 = (await api_client.post(f"/api/contracts/{aid}/share", json={"version": 2})).json()
                v2_approved = (await api_client.post(f"/api/share/{share_v2['token']}/approve")).json()

                # Direct approval response, version endpoint, share endpoint, and idempotent re-approve all include V2 vs V1 diff.
                v2_changes = v2_approved["changes"]
                self.assertEqual(v2_changes["previous_version"], 1)
                self.assertEqual(v2_changes["added_count"], 1)
                self.assertEqual(v2_changes["modified_count"], 1)
                self.assertEqual(v2_changes["removed_count"], 1)
                self.assertEqual(v2_changes["unchanged_count"], 1)

                mod_row = next(r for r in v2_changes["rows"] if r["id"] == "R2")
                self.assertEqual(mod_row["operation"], "modify")
                self.assertEqual(mod_row["before"]["kind"], "excluded")
                self.assertEqual(mod_row["after"]["kind"], "included")
                self.assertEqual(mod_row["after"]["text"], "UPI instant payments enabled")

                rem_row = next(r for r in v2_changes["rows"] if r["id"] == "R3")
                self.assertEqual(rem_row["operation"], "remove")
                self.assertEqual(rem_row["before"]["text"], "Fee INR 10000")

                add_row = next(r for r in v2_changes["rows"] if r["id"] == "R4")
                self.assertEqual(add_row["operation"], "add")
                self.assertEqual(add_row["after"]["text"], "Launch Jan 15")

                # Outside chatter never leaks into commit diffs
                self.assertNotIn("Razorpay", json.dumps(v2_changes))

                # Compare V3 against V2 (modifies R4 only) and approve V3
                v3_diff = (await api_client.post(f"/api/contracts/{aid}/compare", data={"text": "Move launch to Jan 20."})).json()
                v3_approved = (await api_client.post(f"/api/contracts/{aid}/approve", json={"version": 3, "revision": v3_diff["revision"]})).json()
                self.assertEqual(v3_approved["changes"]["previous_version"], 2)
                self.assertEqual(v3_approved["changes"]["modified_count"], 1)
                self.assertEqual(v3_approved["changes"]["unchanged_count"], 2)

                # History keeps V1 initial (+3), V2 vs V1 (+1 ~1 -1), and V3 vs V2 (~1) intact after approvals!
                history = (await api_client.get(f"/api/contracts/{aid}/versions")).json()
                by_ver = {v["version"]: v for v in history["versions"]}
                self.assertIsNone(by_ver[1]["changes"]["previous_version"])
                self.assertEqual(by_ver[1]["changes"]["added_count"], 3)
                self.assertEqual(by_ver[2]["changes"]["previous_version"], 1)
                self.assertEqual((by_ver[2]["changes"]["added_count"], by_ver[2]["changes"]["modified_count"], by_ver[2]["changes"]["removed_count"]), (1, 1, 1))
                self.assertEqual(by_ver[3]["changes"]["previous_version"], 2)
                self.assertEqual((by_ver[3]["changes"]["added_count"], by_ver[3]["changes"]["modified_count"], by_ver[3]["changes"]["removed_count"]), (0, 1, 0))

                # Each version exposes its exact source in workspace history without misattributing carried-over V1 clauses to V2's source
                sources = history["sources"]
                self.assertEqual(sources["1"]["source"]["kind"], "manual")
                self.assertEqual(set(sources["1"]["term_source_ids"].keys()), {"R1", "R2", "R3"})
                self.assertEqual(sources["2"]["source"]["kind"], "manual")
                self.assertIn("Switch payments to UPI", sources["2"]["source"]["passages"][0]["text"])
                self.assertEqual(set(sources["2"]["term_source_ids"].keys()), {"R2", "R4"})
                self.assertNotIn("R1", sources["2"]["term_source_ids"])
                self.assertIn("Move launch to Jan 20", sources["3"]["source"]["passages"][0]["text"])
                self.assertEqual(set(sources["3"]["term_source_ids"].keys()), {"R4"})

                # Legacy share link missing `changes` still hydrates diff dynamically AND preserves privacy (no private source_ids/sources)
                legacy_token = "legacy-tok-v2"
                legacy_snap = dict(share_v2["version_view"])
                legacy_snap.pop("changes", None)
                legacy_row = dict(store.share_links[share_v2["token"]])
                legacy_row["token"] = legacy_token
                legacy_row["snapshot_json"] = legacy_snap
                store.share_links[legacy_token] = legacy_row
                loaded_legacy = (await api_client.get(f"/api/share/{legacy_token}")).json()
                self.assertEqual(loaded_legacy["version_view"]["changes"]["previous_version"], 1)
                self.assertEqual(loaded_legacy["version_view"]["changes"]["modified_count"], 1)
                self.assertNotIn("sources", loaded_legacy)
                self.assertNotIn("source_ids", json.dumps(loaded_legacy["version_view"]))

