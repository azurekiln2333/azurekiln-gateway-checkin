"""Renewal transport regressions; all upstream responses are synthetic."""

import json
import subprocess
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import chatflows


class RefreshTests(unittest.TestCase):
    def setUp(self):
        self.curl = patch("chatflows.shutil.which", return_value="curl")
        self.curl.start()
        self.addCleanup(self.curl.stop)

    def response(self, data=None, status=200, returncode=0, raw=None):
        if raw is None:
            raw = json.dumps(data if data is not None else {
                "code": 0, "data": {"access_token": "new.access", "refresh_token": "new.refresh",
                                    "expires_in": 3600, "token_type": "Bearer"},
            }).encode()
        return SimpleNamespace(returncode=returncode, stdout=raw + b"\n" + str(status).encode(),
                               stderr=b"never expose upstream output old.refresh")

    def test_rotation_uses_only_stdin_and_returns_selected_fields(self):
        payload = {"code": 0, "data": {"access_token": "new.access", "refresh_token": "new.refresh",
                                      "expires_in": 3600, "token_type": "bearer", "private": "ignore"}}
        with patch("chatflows.subprocess.run", return_value=self.response(payload)) as run:
            status, result = chatflows.request_refresh("old.refresh")
        self.assertEqual(status, 200)
        self.assertEqual(result["data"], {"access_token": "new.access", "refresh_token": "new.refresh",
                                          "expires_in": 3600, "token_type": "Bearer"})
        command = run.call_args.args[0]
        options = run.call_args.kwargs
        self.assertNotIn("old.refresh", " ".join(command))
        self.assertEqual(command[-1], chatflows.REFRESH_URL)
        self.assertNotIn("--insecure", command)
        self.assertNotIn("--location", command)
        self.assertNotIn("--retry", command)
        config = options["input"].decode()
        self.assertTrue(config.endswith("\n"))
        body = json.loads(config.removeprefix("data = ").strip())
        self.assertEqual(json.loads(body), {"refresh_token": "old.refresh"})
        run.assert_called_once()

    def test_bad_credentials_are_rejected_before_transport(self):
        for token in (None, 12, "", "bad token", 'x"\nurl="https://other.test', "x" * 8193):
            with self.subTest(token_type=type(token).__name__), patch("chatflows.subprocess.run") as run:
                with self.assertRaises(chatflows.RefreshError) as error:
                    chatflows.request_refresh(token)
                self.assertEqual(error.exception.status, 400)
                run.assert_not_called()

    def test_timeout_is_never_retried_and_does_not_expose_secrets(self):
        for failure in (subprocess.TimeoutExpired("curl", 25), OSError("old.refresh")):
            with patch("chatflows.subprocess.run", side_effect=failure) as run:
                with self.assertRaises(chatflows.RefreshError) as error:
                    chatflows.request_refresh("old.refresh")
                self.assertNotIn("old.refresh", str(error.exception))
                run.assert_called_once()

    def test_http_failures_are_sanitized_and_not_retried(self):
        for status, expected in ((302, 502), (400, 401), (401, 401), (403, 401), (429, 429), (500, 502)):
            with self.subTest(status=status), patch("chatflows.subprocess.run", return_value=self.response(
                    {"message": "old.refresh"}, status)) as run:
                with self.assertRaises(chatflows.RefreshError) as error:
                    chatflows.request_refresh("old.refresh")
                self.assertEqual(error.exception.status, expected)
                self.assertNotIn("old.refresh", str(error.exception))
                run.assert_called_once()

    def test_incomplete_or_malformed_success_is_not_a_rotation(self):
        valid = {"access_token": "new.access", "refresh_token": "new.refresh", "expires_in": 3600}
        cases = [[], {"code": False, "data": valid}, {"code": 0}, {"code": 401, "message": "old.refresh"}]
        for field, bad in (("access_token", None), ("refresh_token", ""), ("expires_in", True),
                           ("expires_in", 0), ("token_type", "Basic")):
            cases.append({"code": 0, "data": {**valid, field: bad}})
        for payload in cases:
            with self.subTest(payload=payload), patch("chatflows.subprocess.run", return_value=self.response(payload)):
                with self.assertRaises(chatflows.RefreshError) as error:
                    chatflows.request_refresh("old.refresh")
                self.assertNotIn("old.refresh", str(error.exception))

    def test_invalid_json_large_responses_and_curl_failures(self):
        cases = [self.response(raw=b"not json"), self.response(raw=b"x" * (chatflows.MAX_RESPONSE_BYTES + 1)),
                 self.response(returncode=28), self.response(returncode=60),
                 SimpleNamespace(returncode=0, stdout=b"invalid", stderr=b"")]
        for result in cases:
            with patch("chatflows.subprocess.run", return_value=result):
                with self.assertRaises(chatflows.RefreshError):
                    chatflows.request_refresh("old.refresh")

    def test_missing_curl_is_reported(self):
        with patch("chatflows.shutil.which", return_value=None):
            with self.assertRaises(chatflows.RefreshError) as error:
                chatflows.request_refresh("old.refresh")
            self.assertEqual(error.exception.status, 503)


if __name__ == "__main__":
    unittest.main()

