import json
import os
import unittest
from copy import deepcopy
from unittest.mock import MagicMock, patch

import httpx
from botocore.exceptions import ClientError

from api import db, storage
from api.audio import BYTES_PER_SECOND, encode_wav
from api.contracts import MAX_RECORDS, records
from api.main import app, provider_client
from api.speech import STT_URL


def recording():
    return {"file": ("note.wav", encode_wav(bytes(BYTES_PER_SECOND)), "audio/wav")}


class FakePostgresStore:
    """In-memory stand-in for Neon Postgres that enforces key invariants."""

    def __init__(self):
        self.rows: dict[str, dict] = {}
        self.versions: dict[tuple[str, int], dict] = {}
        self.approvals: dict[str, list[dict]] = {}
        self.notes: dict[str, list[str]] = {}
        self.fail_on_upsert = False
        self.fail_on_confirm = False

    def upsert_record(
        self,
        key: str,
        source_json: dict,
        audio_key: str | None,
        agreement_json: dict | None,
        next_id: int,
        comparison_json: dict | None,
    ) -> None:
        if self.fail_on_upsert:
            raise RuntimeError("Simulated Postgres write failure")
        existing = self.rows.get(key)
        preserved_audio = audio_key if audio_key is not None else (existing["audio_key"] if existing else None)
        self.rows[key] = {
            "id": key,
            "source_json": deepcopy(source_json),
            "audio_key": preserved_audio,
            "agreement_json": deepcopy(agreement_json) if agreement_json is not None else None,
            "next_id": next_id,
            "comparison_json": deepcopy(comparison_json) if comparison_json is not None else None,
        }

    def confirm_record(
        self,
        key: str,
        source_json: dict,
        audio_key: str | None,
        agreement_json: dict,
        next_id: int,
        comparison_json: dict | None,
        version: int = 1,
        status: str = "confirmed",
    ) -> None:
        if self.fail_on_confirm:
            raise RuntimeError("Simulated Postgres transaction rollback")
        # Atomic: both rows are written or neither is.
        self.upsert_record(key, source_json, audio_key, agreement_json, next_id, comparison_json)
        if (key, version) not in self.versions:
            self.versions[(key, version)] = {
                "version": version,
                "status": status,
                "snapshot_json": deepcopy(agreement_json),
            }

    def save_comparison(
        self,
        key: str,
        source_json: dict,
        audio_key: str | None,
        agreement_json: dict | None,
        next_id: int,
        comparison_json: dict,
        note_id: str,
    ) -> None:
        self.upsert_record(key, source_json, audio_key, agreement_json, next_id, comparison_json)
        linked = self.notes.setdefault(key, [])
        if note_id not in linked:
            linked.append(note_id)

    def list_versions(self, agreement_id: str) -> list[dict]:
        return [
            deepcopy(v)
            for (aid, _), v in sorted(self.versions.items(), key=lambda item: item[0][1])
            if aid == agreement_id
        ]

    def list_approvals(self, agreement_id: str) -> list[dict]:
        return deepcopy(self.approvals.get(agreement_id, []))

    def list_agreement_notes(self, agreement_id: str) -> list[str]:
        return list(self.notes.get(agreement_id, []))

    def get_record(self, key: str) -> dict | None:
        row = self.rows.get(key)
        return deepcopy(row) if row else None


class FakeObjectStore:
    def __init__(self):
        self.objects: dict[str, bytes] = {}
        self.deleted_keys: list[str] = []

    def upload_audio(self, note_id: str, data: bytes) -> str:
        key = f"notes/{note_id}.wav"
        self.objects[key] = data
        return key

    def download_audio(self, key: str) -> bytes | None:
        return self.objects.get(key)

    def delete_object(self, key: str) -> None:
        self.deleted_keys.append(key)
        self.objects.pop(key, None)


class PersistenceAdversarialTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.fake_db = FakePostgresStore()
        self.fake_s3 = FakeObjectStore()
        keys = patch.dict(
            os.environ,
            GNANI_API_KEY="test",
            ADAPTION_API_KEY="test",
            DATABASE_URL='"postgresql://direct-host/db?sslmode=require"',
            DATABASE_URL_POOLED='"postgresql://pooled-host/db?sslmode=require"',
            AWS_ENDPOINT_URL_S3="https://storage.example.com",
            AWS_ACCESS_KEY_ID="test-ak",
            AWS_SECRET_ACCESS_KEY="test-sk",
            AWS_REGION="ap-southeast-1",
            S3_BUCKET="test-bucket",
        )
        keys.start()
        self.addCleanup(keys.stop)
        self.addCleanup(records.clear)

        patchers = [
            patch.object(db, "upsert_record", side_effect=self.fake_db.upsert_record),
            patch.object(db, "confirm_record", side_effect=self.fake_db.confirm_record),
            patch.object(db, "save_comparison", side_effect=self.fake_db.save_comparison),
            patch.object(db, "list_versions", side_effect=self.fake_db.list_versions),
            patch.object(db, "list_approvals", side_effect=self.fake_db.list_approvals),
            patch.object(db, "list_agreement_notes", side_effect=self.fake_db.list_agreement_notes),
            patch.object(db, "get_record", side_effect=self.fake_db.get_record),
            patch.object(storage, "upload_audio", side_effect=self.fake_s3.upload_audio),
            patch.object(storage, "download_audio", side_effect=self.fake_s3.download_audio),
            patch.object(storage, "delete_object", side_effect=self.fake_s3.delete_object),
        ]
        for p in patchers:
            p.start()
            self.addCleanup(p.stop)

        self.transcript = "Table booking requires login. Email confirmations included."
        self.extract_items = [
            {"kind": "included", "text": "Table booking requires login", "source_ids": [1]},
            {"kind": "included", "text": "Email confirmations", "source_ids": [2]},
        ]
        self.compare_items = [
            {
                "operation": "modify",
                "target_id": "R1",
                "kind": "included",
                "text": "Guest booking without login",
                "source_ids": [1],
            },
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

    async def test_survives_cache_eviction_and_server_restart(self):
        res = await self.client.post("/api/contracts/create", files=recording())
        self.assertEqual(res.status_code, 200, res.text)
        agreement_id = res.json()["id"]

        confirm = await self.client.post(f"/api/contracts/{agreement_id}/confirm", json={"revision": 1})
        self.assertEqual(confirm.status_code, 200, confirm.text)
        self.assertIn((agreement_id, 1), self.fake_db.versions)

        # Compare a second voice note and review it.
        self.transcript = "Login hata do, guest booking chahiye."
        diff_res = await self.client.post(f"/api/contracts/{agreement_id}/compare", files=recording())
        self.assertEqual(diff_res.status_code, 200, diff_res.text)
        note2_id = diff_res.json()["note"]["note_id"]

        # Simulate process restart / full cache eviction.
        records.clear()

        reloaded_agr = await self.client.get(f"/api/contracts/{agreement_id}")
        self.assertEqual(reloaded_agr.status_code, 200)
        self.assertEqual(reloaded_agr.json()["status"], "confirmed")

        reloaded_diff = await self.client.get(f"/api/contracts/{agreement_id}/diff")
        self.assertEqual(reloaded_diff.status_code, 200)
        self.assertEqual(reloaded_diff.json()["rows"][0]["after"]["text"], "Guest booking without login")

        reloaded_draft = await self.client.get(f"/api/contracts/{agreement_id}/draft")
        self.assertEqual(reloaded_draft.status_code, 200)

        # Audio for both notes streams from S3 even after cache clear.
        for nid in (agreement_id, note2_id):
            audio_res = await self.client.get(f"/api/notes/{nid}/audio")
            self.assertEqual(audio_res.status_code, 200)
            self.assertEqual(audio_res.headers["content-type"], "audio/wav")

        # Non-existent ID still returns 404.
        missing = await self.client.get("/api/contracts/does_not_exist")
        self.assertEqual(missing.status_code, 404)

    async def test_db_failure_on_edit_does_not_corrupt_cached_agreement(self):
        res = await self.client.post("/api/contracts/structure", json={"text": self.transcript})
        self.assertEqual(res.status_code, 200)
        agreement_id = res.json()["id"]

        self.fake_db.fail_on_upsert = True
        with self.assertRaises(RuntimeError):
            await self.client.patch(
                f"/api/contracts/{agreement_id}",
                json={"revision": 1, "upsert": [{"id": "R1", "kind": "included", "text": "Corrupted edit", "source_ids": [1]}]},
            )
        self.fake_db.fail_on_upsert = False

        # Cache and DB must still hold the original revision=1 untouched.
        fetched = await self.client.get(f"/api/contracts/{agreement_id}")
        self.assertEqual(fetched.json()["revision"], 1)
        self.assertEqual(fetched.json()["terms"][0]["text"], "Table booking requires login")

    async def test_db_failure_on_confirm_does_not_leave_half_confirmed_cache_or_version(self):
        res = await self.client.post("/api/contracts/structure", json={"text": self.transcript})
        agreement_id = res.json()["id"]

        self.fake_db.fail_on_confirm = True
        with self.assertRaises(RuntimeError):
            await self.client.post(f"/api/contracts/{agreement_id}/confirm", json={"revision": 1})
        self.fake_db.fail_on_confirm = False

        # Status must still be 'draft' in both cache and DB, with zero versions recorded.
        fetched = await self.client.get(f"/api/contracts/{agreement_id}")
        self.assertEqual(fetched.json()["status"], "draft")
        self.assertNotIn((agreement_id, 1), self.fake_db.versions)

    async def test_db_failure_on_diff_review_does_not_corrupt_cached_diff(self):
        res = await self.client.post("/api/contracts/structure", json={"text": self.transcript})
        agreement_id = res.json()["id"]
        await self.client.post(f"/api/contracts/{agreement_id}/confirm", json={"revision": 1})
        await self.client.post(f"/api/contracts/{agreement_id}/compare", files=recording())

        self.fake_db.fail_on_upsert = True
        with self.assertRaises(RuntimeError):
            await self.client.patch(
                f"/api/contracts/{agreement_id}/diff",
                json={"revision": 1, "changes": [{"id": "R1", "action": "accept"}]},
            )
        self.fake_db.fail_on_upsert = False

        diff = (await self.client.get(f"/api/contracts/{agreement_id}/diff")).json()
        self.assertEqual(diff["revision"], 1)
        self.assertEqual(diff["rows"][0]["review"], "pending")

    async def test_s3_upload_is_cleaned_up_when_postgres_save_fails(self):
        self.fake_db.fail_on_upsert = True
        with self.assertRaises(RuntimeError):
            await self.client.post("/api/transcribe", files=recording())
        self.fake_db.fail_on_upsert = False

        self.assertEqual(len(self.fake_s3.deleted_keys), 1)
        self.assertEqual(self.fake_s3.objects, {})

    async def test_replace_comparison_succeeds_even_after_cache_eviction(self):
        res = await self.client.post("/api/contracts/structure", json={"text": self.transcript})
        agreement_id = res.json()["id"]
        await self.client.post(f"/api/contracts/{agreement_id}/confirm", json={"revision": 1})

        first = await self.client.post(f"/api/contracts/{agreement_id}/compare", files=recording())
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.json()["revision"], 1)

        # Force reload from Postgres (new Comparison object instance in memory).
        records.clear()
        self.transcript = "Also add WhatsApp notifications."
        self.compare_items = [
            {"operation": "add", "target_id": None, "kind": "included", "text": "WhatsApp notifications", "source_ids": [1]},
        ]
        second = await self.client.post(
            f"/api/contracts/{agreement_id}/compare",
            files=recording(),
            data={"replace_revision": "1"},
        )
        self.assertEqual(second.status_code, 200, second.text)
        self.assertEqual(second.json()["revision"], 2)

    async def test_repeated_confirm_is_idempotent_and_does_not_overwrite_v1(self):
        res = await self.client.post("/api/contracts/structure", json={"text": self.transcript})
        agreement_id = res.json()["id"]

        r1 = await self.client.post(f"/api/contracts/{agreement_id}/confirm", json={"revision": 1})
        self.assertEqual(r1.status_code, 200)
        self.fake_db.fail_on_confirm = True
        # Already confirmed: should return early without re-running confirm_record.
        r2 = await self.client.post(f"/api/contracts/{agreement_id}/confirm", json={"revision": 1})
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(r2.json()["status"], "confirmed")

    async def test_cache_bound_evicts_oldest_without_losing_db_persistence(self):
        created_ids = []
        for i in range(MAX_RECORDS + 3):
            r = await self.client.post(
                "/api/contracts/structure",
                json={"text": f"Scope item {i}. Email item {i}."},
            )
            self.assertEqual(r.status_code, 200, r.text)
            created_ids.append(r.json()["id"])

        self.assertEqual(len(records), MAX_RECORDS)
        self.assertNotIn(created_ids[0], records)
        # Oldest evicted from RAM cache is still recoverable from Postgres.
        oldest = await self.client.get(f"/api/contracts/{created_ids[0]}")
        self.assertEqual(oldest.status_code, 200)
        self.assertEqual(oldest.json()["id"], created_ids[0])


class DbAndStorageUnitTests(unittest.TestCase):
    def test_dsn_quote_stripping_and_direct_vs_pooled_precedence(self):
        with patch.dict(
            os.environ,
            {"DATABASE_URL": ' "postgresql://direct" ', "DATABASE_URL_POOLED": "'postgresql://pooled'"},
            clear=True,
        ):
            self.assertTrue(db.db_enabled())
            self.assertEqual(db.direct_dsn(), "postgresql://direct")
            self.assertEqual(db.pooled_dsn(), "postgresql://pooled")

        with patch.dict(os.environ, {"DATABASE_URL": "postgresql://direct", "SCOPEDIFF_DISABLE_PERSISTENCE": "1"}, clear=True):
            self.assertFalse(db.db_enabled())

    def test_db_validation_rejects_invalid_next_id_version_and_blank_status(self):
        with self.assertRaises(ValueError):
            db.upsert_record("k", {}, None, None, 0, None)
        with self.assertRaises(ValueError):
            db.confirm_record("k", {}, None, {}, 1, None, version=0)
        with self.assertRaises(ValueError):
            db.confirm_record("k", {}, None, {}, 1, None, version=1, status="   ")
        with self.assertRaises(ValueError):
            db.save_version("k", 0, "confirmed", {})
        with self.assertRaises(ValueError):
            db.save_version("k", 1, "", {})

    def test_confirm_record_executes_atomic_transaction_with_immutable_version(self):
        executed = []
        mock_conn = MagicMock()
        mock_conn.__enter__.return_value = mock_conn
        mock_conn.transaction.return_value.__enter__.return_value = None
        mock_conn.execute.side_effect = lambda sql, params=None: executed.append((sql, params))

        with patch.dict(os.environ, {"DATABASE_URL_POOLED": "postgresql://pooled"}, clear=True):
            with patch("api.db.psycopg.connect", return_value=mock_conn) as mock_connect:
                db.confirm_record(
                    key="agr1",
                    source_json={"kind": "manual", "passages": []},
                    audio_key=None,
                    agreement_json={"id": "agr1", "status": "confirmed"},
                    next_id=2,
                    comparison_json=None,
                )
        mock_connect.assert_called_once_with("postgresql://pooled", connect_timeout=10)
        self.assertEqual(len(executed), 2)
        self.assertIn("ON CONFLICT (id) DO UPDATE", executed[0][0])
        self.assertIn("ON CONFLICT (agreement_id, version) DO NOTHING", executed[1][0])

    def test_s3_client_recreates_when_credentials_change_and_propagates_non_404_errors(self):
        storage._client_for.cache_clear()
        with patch("api.storage.boto3.client") as mock_boto:
            mock_s3 = MagicMock()
            mock_boto.return_value = mock_s3

            with patch.dict(
                os.environ,
                {
                    "AWS_ENDPOINT_URL_S3": "https://s3-a.example.com",
                    "AWS_ACCESS_KEY_ID": "ak1",
                    "AWS_SECRET_ACCESS_KEY": "sk1",
                    "AWS_REGION": "ap-southeast-1",
                    "S3_BUCKET": "b1",
                },
                clear=True,
            ):
                storage.upload_audio("n1", b"wav1")

            with patch.dict(
                os.environ,
                {
                    "AWS_ENDPOINT_URL_S3": "https://s3-b.example.com",
                    "AWS_ACCESS_KEY_ID": "ak2",
                    "AWS_SECRET_ACCESS_KEY": "sk2",
                    "AWS_REGION": "us-east-1",
                    "S3_BUCKET": "b2",
                },
                clear=True,
            ):
                storage.upload_audio("n2", b"wav2")

            self.assertEqual(mock_boto.call_count, 2)

            # 404 / NoSuchKey returns None, while AccessDenied raises.
            mock_s3.get_object.side_effect = ClientError(
                {"Error": {"Code": "NoSuchKey", "Message": "missing"}}, "GetObject"
            )
            self.assertIsNone(storage.download_audio("notes/missing.wav"))

            mock_s3.get_object.side_effect = ClientError(
                {"Error": {"Code": "AccessDenied", "Message": "denied"}}, "GetObject"
            )
            with self.assertRaises(ClientError):
                storage.download_audio("notes/forbidden.wav")
