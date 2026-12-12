import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from api import main


class TestSpaServing(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.dist = Path(self.tmpdir.name)
        (self.dist / "assets").mkdir()
        (self.dist / "index.html").write_text("<html><body>Verbatim SPA</body></html>", encoding="utf-8")
        (self.dist / "favicon.svg").write_text("<svg>logo</svg>", encoding="utf-8")
        (self.dist / "assets" / "app.js").write_text("console.log('ok');", encoding="utf-8")
        self.patcher = patch.object(main, "WEB_DIST_DIR", self.dist)
        self.patcher.start()
        self.client = TestClient(main.app)

    def tearDown(self) -> None:
        self.patcher.stop()
        self.tmpdir.cleanup()

    def test_root_and_share_fallback_serve_index_html(self) -> None:
        for path in ("/", "/share/abc-token-123", "/share/nested/extra"):
            res = self.client.get(path)
            self.assertEqual(res.status_code, 200, path)
            self.assertIn("Verbatim SPA", res.text)

    def test_static_assets_and_favicon_are_served(self) -> None:
        js = self.client.get("/assets/app.js")
        self.assertEqual(js.status_code, 200)
        self.assertIn("console.log('ok')", js.text)

        fav = self.client.get("/favicon.svg")
        self.assertEqual(fav.status_code, 200)
        self.assertIn("<svg>logo</svg>", fav.text)

    def test_missing_asset_and_unknown_api_return_404(self) -> None:
        for path in ("/assets/missing.js", "/api/does-not-exist", "/api"):
            res = self.client.get(path)
            self.assertEqual(res.status_code, 404, path)

    def test_path_traversal_cannot_escape_dist(self) -> None:
        outside = self.dist.parent / "secret.txt"
        outside.write_text("TOP_SECRET", encoding="utf-8")
        res = self.client.get("/..%2Fsecret.txt")
        self.assertNotIn("TOP_SECRET", res.text)

    def test_missing_build_returns_404_cleanly(self) -> None:
        (self.dist / "index.html").unlink()
        res = self.client.get("/")
        self.assertEqual(res.status_code, 404)

    def test_health_is_not_shadowed_by_spa_route(self) -> None:
        res = self.client.get("/health")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["status"], "ok")


if __name__ == "__main__":
    unittest.main()
