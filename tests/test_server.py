import http.client
import json
import subprocess
import threading
import unittest
from unittest.mock import Mock, patch

from server import CheckinServer, UpstreamError, request_upstream


STATUS = {
    "code": 0,
    "message": "success",
    "data": {
        "user_id": 123, "email": "demo@example.test", "balance": -0.33228259,
        "period_key": "2026-12-04", "amount": 50.0, "can_checkin": True,
        "checked_in": False, "checked_in_at": None,
        "next_reset_at": "2026-12-05T12:00:00+08:00",
        "timezone": "Asia/Shanghai", "reset_hour": 12,
    },
}


class HTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = CheckinServer(("127.0.0.1", 0))
        cls.worker = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.worker.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.worker.join()

    def setUp(self):
        self.transport = Mock(return_value=(200, STATUS))
        self.server.transport = self.transport

    def request(self, path, method="GET", headers=None, body=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        try:
            connection.request(method, path, body=body, headers=headers or {})
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            connection.close()

    def test_static_files_and_head(self):
        for path, marker in (("/", b"tokenForm"), ("/app.js", b"/api/checkin/status"), ("/styles.css", b"@media")):
            with self.subTest(path=path):
                status, headers, body = self.request(path)
                self.assertEqual(status, 200)
                self.assertIn(marker, body)
                self.assertEqual(headers["Cache-Control"], "no-store")
                self.assertIn("frame-ancestors 'none'", headers["Content-Security-Policy"])
        status, _, body = self.request("/", "HEAD")
        self.assertEqual((status, body), (200, b""))
        self.transport.assert_not_called()

    def test_credentials_required(self):
        for auth in (None, "Basic nope", "Bearer bad token"):
            with self.subTest(auth=auth):
                status, _, body = self.request("/api/checkin/status", headers={"Authorization": auth} if auth else {})
                self.assertEqual(status, 401)
                self.assertEqual(json.loads(body)["code"], 401)
        self.transport.assert_not_called()

    def test_status_proxies_credentials_and_data(self):
        status, _, body = self.request("/api/checkin/status", headers={"Authorization": "Bearer test.token.value"})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), STATUS)
        self.transport.assert_called_once_with("GET", "/api/checkin/status", "test.token.value")

    def test_checkin_posts_once_and_preserves_reward(self):
        reward = {"code": 0, "data": {"amount": 50}}
        self.transport.return_value = 200, reward
        status, _, body = self.request("/api/checkin", "POST", {"Authorization": "Bearer test.token.value"})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), reward)
        self.transport.assert_called_once_with("POST", "/api/checkin", "test.token.value")

    def test_upstream_auth_and_duplicate_status_preserved(self):
        for code, method, path in ((401, "GET", "/api/checkin/status"), (409, "POST", "/api/checkin")):
            with self.subTest(code=code):
                data = {"code": code, "message": "upstream message"}
                self.transport.return_value = code, data
                status, _, body = self.request(path, method, {"Authorization": "Bearer test.token.value"})
                self.assertEqual(status, code)
                self.assertEqual(json.loads(body), data)

    def test_timeout_is_json_and_not_retried(self):
        self.transport.side_effect = UpstreamError(504, "request timed out")
        status, _, body = self.request("/api/checkin", "POST", {"Authorization": "Bearer test.token.value"})
        self.assertEqual(status, 504)
        self.assertEqual(json.loads(body)["code"], 504)
        self.transport.assert_called_once()

    def test_other_sites_cannot_use_local_proxy(self):
        for headers in ({"Host": "evil.test"}, {"Origin": "https://evil.test"}, {"Origin": "null"}):
            with self.subTest(headers=headers):
                status, _, _ = self.request("/api/checkin", "POST", {"Authorization": "Bearer test.token.value", **headers})
                self.assertEqual(status, 403)
        self.transport.assert_not_called()

    def test_same_origin_allowed(self):
        headers = {"Authorization": "Bearer test.token.value", "Origin": f"http://127.0.0.1:{self.server.server_port}"}
        status, _, _ = self.request("/api/checkin", "POST", headers)
        self.assertEqual(status, 200)

    def test_unlisted_files_and_paths_are_not_served(self):
        for path in ("/server.py", "/.env", "/../server.py", "/api/anything"):
            with self.subTest(path=path):
                status, _, _ = self.request(path)
                self.assertEqual(status, 404)
        self.transport.assert_not_called()

    def test_wrong_methods_query_credentials_and_bodies_rejected(self):
        for path, method, body, expected in (
            ("/api/checkin", "GET", None, 405),
            ("/api/checkin/status", "POST", None, 405),
            ("/api/checkin?token=secret", "POST", None, 400),
            ("/api/checkin", "POST", "{}", 400),
        ):
            with self.subTest(path=path, method=method):
                status, _, _ = self.request(path, method, {"Authorization": "Bearer test.token.value"}, body)
                self.assertEqual(status, expected)
        self.transport.assert_not_called()


class TransportTests(unittest.TestCase):
    def result(self, stdout=b'{"code":0,"data":{"amount":50}}\n200', returncode=0):
        return subprocess.CompletedProcess([], returncode, stdout, b"")

    @patch("server.shutil.which", return_value="curl")
    @patch("server.subprocess.run")
    def test_token_only_on_stdin_and_no_redirects_or_retries(self, run, _which):
        run.return_value = self.result()
        status, data = request_upstream("POST", "/api/checkin", "secret.token.value")
        self.assertEqual(status, 200)
        self.assertEqual(data["data"]["amount"], 50)
        command = run.call_args.args[0]
        self.assertNotIn("secret.token.value", " ".join(command))
        self.assertEqual(run.call_args.kwargs["input"], b'header = "Authorization: Bearer secret.token.value"\n')
        self.assertEqual(command[-1], "https://ai.chatflowsai.com/api/checkin")
        self.assertEqual(command[command.index("--request") + 1], "POST")
        for argument in ("--retry", "--location", "-L", "--insecure", "-k"):
            self.assertNotIn(argument, command)
        run.assert_called_once()

    @patch("server.shutil.which", return_value="curl")
    @patch("server.subprocess.run")
    def test_bad_responses_and_transport_failures(self, run, _which):
        for result, expected in (
            (self.result(b"<html>blocked</html>\n403"), 502),
            (self.result(b"[]\n200"), 502),
            (self.result(b"{}\n302"), 502),
            (self.result(b"bad response"), 502),
            (self.result(returncode=28), 504),
            (self.result(returncode=35), 502),
        ):
            with self.subTest(result=result, expected=expected):
                run.reset_mock()
                run.return_value = result
                with self.assertRaises(UpstreamError) as caught:
                    request_upstream("POST", "/api/checkin", "test.token.value")
                self.assertEqual(caught.exception.status, expected)
                run.assert_called_once()

    @patch("server.shutil.which", return_value="curl")
    @patch("server.subprocess.run", side_effect=subprocess.TimeoutExpired("curl", 25))
    def test_process_timeout_is_not_retried(self, run, _which):
        with self.assertRaises(UpstreamError) as caught:
            request_upstream("POST", "/api/checkin", "test.token.value")
        self.assertEqual(caught.exception.status, 504)
        run.assert_called_once()

    @patch("server.shutil.which", return_value=None)
    def test_missing_curl_explained(self, _which):
        with self.assertRaises(UpstreamError) as caught:
            request_upstream("GET", "/api/checkin/status", "test.token.value")
        self.assertEqual(caught.exception.status, 503)

    def test_token_injection_and_arbitrary_upstream_rejected(self):
        for method, path, token in (
            ("GET", "/api/checkin/status", 'bad"\nurl="https://evil.test'),
            ("GET", "https://evil.test", "test.token.value"),
            ("GET", "/api/checkin", "test.token.value"),
        ):
            with self.subTest(path=path):
                with self.assertRaises(UpstreamError):
                    request_upstream(method, path, token)


if __name__ == "__main__":
    unittest.main()
