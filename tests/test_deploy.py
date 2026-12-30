"""Synthetic transport tests: no network requests and no real session data."""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("manage_addon", Path(__file__).parents[1] / "deploy/manage-addon.py")
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class TransportTests(unittest.TestCase):
    def invoke(self, origin, cookie=True):
        requests = []
        class Response(io.BytesIO):
            def __enter__(self): return self
            def __exit__(self, *args): self.close()
        class Opener:
            def open(self, request, timeout=None):
                requests.append(request)
                path = request.full_url
                data = {"version": "3.14.1"} if path.endswith("/app/info") else {"data": []} if path.endswith("/activities/search") else []
                return Response(json.dumps(data).encode())
        with tempfile.TemporaryDirectory() as folder:
            credential = Path(folder) / "synthetic-cookie"
            credential.write_text("session=synthetic-test")
            os.chmod(credential, 0o600)
            args = ["manage-addon.py", "--url", origin, "--zip", "synthetic.zip"]
            if cookie: args += ["--cookie-file", str(credential)]
            with patch("sys.argv", args), patch.object(helper, "package", return_value=(b"", {"version": helper.VERSION})), patch.object(helper.urllib.request, "build_opener", return_value=Opener()), contextlib.redirect_stdout(io.StringIO()):
                helper.main()
        return requests

    def test_remote_http_rejected_before_request(self):
        for origin in ["http://example.test", "http://192.0.2.1", "http://[2001:db8::1]", "http://localhost", "http://0.0.0.0"]:
            with self.subTest(origin=origin), self.assertRaisesRegex(ValueError, "require HTTPS"):
                self.invoke(origin)

    def test_https_carries_authorized_cookie(self):
        requests = self.invoke("https://example.test")
        self.assertEqual(len(requests), 3)
        self.assertTrue(all(r.get_header("Cookie") == "session=synthetic-test" for r in requests))

    def test_literal_loopback_supports_protected_trial(self):
        for origin in ["http://127.0.0.1:18080", "http://[::1]:18080"]:
            with self.subTest(origin=origin):
                self.assertEqual(len(self.invoke(origin)), 3)

    def test_unauthenticated_http_has_no_cookie(self):
        self.assertTrue(all(r.get_header("Cookie") is None for r in self.invoke("http://example.test", False)))

    def test_credential_or_path_urls_rejected(self):
        for origin in ["https://user:secret@example.test", "https://example.test/path", "https://example.test/?token=synthetic"]:
            with self.subTest(origin=origin), self.assertRaisesRegex(ValueError, "exact HTTP"):
                self.invoke(origin)

    def test_redirect_is_not_followed(self):
        self.assertIsNone(helper.NoRedirect().redirect_request(None, None, 302, "", {}, "http://example.test"))


if __name__ == "__main__":
    unittest.main()
