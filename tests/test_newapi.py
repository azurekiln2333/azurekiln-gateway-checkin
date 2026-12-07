"""Mocked coverage for New API sessions, challenges, renewal and scope rules."""

import http.client
import http.cookiejar
import json
import threading
import time
import unittest
from unittest.mock import Mock, patch

import providers
import server


SITE = "https://api.example.test"
USERNAME = "demo-user"
PASSWORD = "demo-password-value"
PUBLIC_KEY = (
    "-----BEGIN PUBLIC KEY-----\n"
    "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0000000000000000\n"
    "-----END PUBLIC KEY-----\n"
)
ENVELOPE_KEY_ID = "kid-2025-12"
ENVELOPE = "v2.d3JhcHBlZA==.bm9uY2U=.Y2lwaGVy"


def body(**overrides):
    payload = {"site": SITE, "username": USERNAME, "password": PASSWORD}
    payload.update(overrides)
    return payload


def envelope(verification=None):
    return {"password_encrypted": ENVELOPE, "encryption_key_id": ENVELOPE_KEY_ID}


def login_ok(user_id=42, sid="sid-42", email="demo@example.test", token="access.token.value",
             expires_in=3600):
    return {
        "success": True,
        "message": "",
        "data": {
            "access_token": token,
            "token_type": "Bearer",
            "access_expires_at": int(time.time()) + expires_in,
            "session": {"sid": sid},
            "user": {"id": user_id, "email": email, "username": USERNAME},
        },
    }


def checkin_status(checked=False, enabled=True, records=None):
    return {
        "success": True,
        "data": {
            "enabled": enabled,
            "min_quota": 100,
            "max_quota": 200,
            "stats": {"checked_in_today": checked, "records": records if records is not None else []},
        },
    }


def capability(enabled=True):
    if not enabled:
        return 200, {"success": True, "data": {"enabled": False}}
    return 200, {"success": True, "data": {"enabled": True, "kid": ENVELOPE_KEY_ID, "public_key": PUBLIC_KEY}}


class FakeUpstream:
    """Ordered, inspectable stand-in for the bounded HTTPS transport."""

    def __init__(self, routes=None):
        self.routes = list(routes or [])
        self.calls = []
        self.cookies = None

    def queue(self, method, path, status, payload):
        self.routes.append((method, path, status, payload))

    def __call__(self, method, url, *, headers=None, body=None, cookies=None):
        self.calls.append({
            "method": method, "url": url, "headers": dict(headers or {}),
            "body": None if body is None else json.loads(json.dumps(body)),
            "cookies": cookies,
        })
        self.cookies = cookies
        if not self.routes:
            raise AssertionError(f"unexpected upstream request {method} {url}")
        want_method, want_path, status, payload = self.routes.pop(0)
        if (method, path_of(url)) != (want_method, want_path):
            raise AssertionError(f"unexpected request {method} {path_of(url)}; wanted {want_method} {want_path}")
        if isinstance(payload, Exception):
            raise payload
        return status, payload


def path_of(url):
    tail = url[len(SITE):] if url.startswith(SITE) else url
    return tail.split("?", 1)[0]


def set_cookie(session_holder, name="new_api_refresh", value="sid-42.refresh-secret"):
    jar = session_holder["cookies"]
    jar.set_cookie(http.cookiejar.Cookie(
        0, name, value, None, False, "api.example.test", False, False,
        "/api/user/auth", True, False, None, False, None, None, {},
    ))


class ProviderTestCase(unittest.TestCase):
    def setUp(self):
        providers.clear_sessions()
        self.fake = FakeUpstream()
        patcher = patch.object(providers, "request_json", self.fake)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(providers.clear_sessions)

    def session(self):
        with providers._sessions_lock:
            self.assertEqual(len(providers._sessions), 1)
            return next(iter(providers._sessions.values()))

    def prime_session(self, **overrides):
        status, payload = providers.login(body())
        self.assertEqual(status, 200, payload)
        return self.session()


class SiteNormalizationTests(unittest.TestCase):
    def test_accepts_and_normalizes_supported_sites(self):
        for value, expected in (
            ("https://api.example.test", "https://api.example.test"),
            ("https://api.example.test/", "https://api.example.test"),
            ("https://API.example.test", "https://api.example.test"),
            ("https://api.example.test/api", "https://api.example.test"),
            ("https://api.example.test/api/", "https://api.example.test"),
            ("https://api.example.test/prefix/api", "https://api.example.test/prefix"),
            ("https://api.example.test:8443/", "https://api.example.test:8443"),
            ("http://localhost:3000", "http://localhost:3000"),
            ("http://127.0.0.1:3000/api", "http://127.0.0.1:3000"),
            ("http://[::1]:8080", "http://[::1]:8080"),
        ):
            with self.subTest(value=value):
                self.assertEqual(providers.normalize_site(value), expected)

    def test_rejects_malformed_or_unsafe_sites(self):
        for value in (
            "", "   ", None, 5, "api.example.test", "ftp://api.example.test",
            "https://api.example.test?x=1", "https://api.example.test#frag",
            "https://user:pass@api.example.test", "https://api.example.test/ path",
            "https://api.example.test\\path", "https://[::1/api.example.test",
            "https://api example.test", "https://api.example.test:99999",
            "http://api.example.test", "https://api..example.test",
            "https://-bad.example.test",
        ):
            with self.subTest(value=value):
                with self.assertRaises(providers.ProviderError) as caught:
                    providers.normalize_site(value)
                self.assertEqual(caught.exception.status, 400)
                self.assertNotIn("pass", caught.exception.message)

    def test_unbalanced_brackets_do_not_escape(self):
        with self.assertRaises(providers.ProviderError):
            providers.normalize_site("https://[::1")


class LoginTests(ProviderTestCase):
    def test_conventional_login_query_self_and_status(self):
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {"message": "not found"})
        self.fake.queue("POST", "/api/user/login", 200, login_ok())
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        status, payload = providers.login(body())
        self.assertEqual(status, 200, payload)
        data = payload["data"]
        self.assertEqual(data["user_id"], 42)
        self.assertEqual(data["email"], "demo@example.test")
        self.assertTrue(data["can_checkin"])
        self.assertFalse(data["checked_in"])
        self.assertEqual((data["reward_min"], data["reward_max"]), (100, 200))
        login_call = self.fake.calls[1]
        self.assertEqual(login_call["body"], {"username": USERNAME, "password": PASSWORD})
        self.assertEqual(login_call["headers"]["Origin"], SITE)

    def test_identity_comes_from_user_self_when_login_omits_user(self):
        minimal = login_ok()
        del minimal["data"]["user"]
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, minimal)
        self.fake.queue("GET", "/api/user/self", 200, {"success": True, "data": {
            "id": 42, "email": "demo@example.test"}})
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        status, payload = providers.login(body())
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["data"]["user_id"], 42)
        self.assertEqual(payload["data"]["email"], "demo@example.test")
        self_call = [call for call in self.fake.calls if path_of(call["url"]) == "/api/user/self"][0]
        self.assertEqual(self_call["headers"]["Origin"], SITE)

    def test_cookie_session_uses_conventional_user_header(self):
        session = self.prime_session()
        session.access_token = ""
        session.session_id = ""
        session.user_id = None
        set_cookie({"cookies": session.cookies})
        # A conventional deployment reads the user from /api/user/self and then
        # expects New-Api-User on later requests.
        self.fake.queue("GET", "/api/user/self", 200, {"success": True, "data": {"id": 42}})
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        status, payload = providers.status(body())
        self.assertEqual(status, 200, payload)
        self.assertEqual(self.fake.calls[-1]["headers"].get("New-Api-User"), "42")
        self.assertNotIn("Authorization", self.fake.calls[-1]["headers"])

    def test_cookie_session_is_not_restarted_on_every_call(self):
        self.prime_session()
        for _ in range(2):
            self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
            status, payload = providers.status(body())
            self.assertEqual(status, 200, payload)
        paths = [path_of(call["url"]) for call in self.fake.calls]
        self.assertEqual(paths, [
            "/api/user/login/encryption-key", "/api/user/login", "/api/user/checkin",
            "/api/user/checkin", "/api/user/checkin"])
        self.assertEqual(paths.count("/api/user/login"), 1)


class ChallengeTests(ProviderTestCase):
    def test_password_encryption_challenge_then_retry(self):
        self.fake.queue("GET", "/api/user/login/encryption-key", 200, capability())
        status, payload = providers.login(body())
        self.assertEqual(status, 428)
        challenge = payload["challenge"]
        self.assertEqual(challenge["type"], "password_encryption")
        self.assertEqual(challenge["kid"], ENVELOPE_KEY_ID)
        self.assertEqual(challenge["public_key"], PUBLIC_KEY)
        self.assertNotIn("verification", payload)
        self.assertEqual(len(self.fake.calls), 1)

        self.fake.queue("GET", "/api/user/login/encryption-key", 200, capability())
        self.fake.queue("POST", "/api/user/login", 200, login_ok())
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        status, payload = providers.login(body(verification=envelope()))
        self.assertEqual(status, 200, payload)
        sent = self.fake.calls[2]["body"]
        self.assertEqual(sent["password_encrypted"], ENVELOPE)
        self.assertEqual(sent["encryption_key_id"], ENVELOPE_KEY_ID)
        self.assertNotIn("password", sent)

    def test_missing_capability_endpoint_keeps_plaintext_login(self):
        self.fake.queue("GET", "/api/user/login/encryption-key", 405, {"message": "nope"})
        self.fake.queue("POST", "/api/user/login", 200, login_ok())
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        self.assertEqual(providers.login(body())[0], 200)
        self.assertEqual(self.fake.calls[1]["body"]["password"], PASSWORD)

    def test_capability_transport_failures_never_downgrade(self):
        for queued in (
            (502, {"code": 502, "message": "boom"}),
            (200, {"success": True, "message": "", "data": {}}),
            (200, {"success": True, "data": {"enabled": True}}),
            (200, {"success": True, "data": {"enabled": True, "kid": "k", "public_key": "not-a-key"}}),
            (200, {"unexpected": True}),
        ):
            with self.subTest(queued=queued):
                providers.clear_sessions()
                self.fake.calls.clear()
                self.fake.routes.clear()
                self.fake.queue("GET", "/api/user/login/encryption-key", *queued)
                status, payload = providers.login(body())
                self.assertEqual(status, 502, payload)
                self.assertEqual(len(self.fake.calls), 1)
                self.assertNotIn("password", json.dumps(payload))

    def test_two_factor_flow_is_retained_and_completed(self):
        challenge = {
            "success": True,
            "data": {
                "require_verification": True,
                "flow_token": "flow-token-value",
                "expires_at": int(time.time()) + 300,
                "methods": [
                    {"method": "2fa", "available": True},
                    {"method": "passkey", "available": False, "reason": "not registered"},
                ],
            },
        }
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, challenge)
        status, payload = providers.login(body())
        self.assertEqual(status, 428)
        self.assertEqual(payload["challenge"]["type"], "two_factor")
        self.assertEqual(payload["challenge"]["methods"][0]["method"], "2fa")
        self.assertEqual(payload["challenge"]["expires_at"], challenge["data"]["expires_at"])
        self.assertEqual(payload["challenge"]["site"], SITE)

        # A repeat query without a code must not resubmit the password.
        status, payload = providers.login(body())
        self.assertEqual(status, 428)
        self.assertEqual(payload["challenge"]["type"], "two_factor")
        self.assertEqual(len(self.fake.calls), 2)

        # A wrong code keeps the retained flow usable.
        self.fake.queue("POST", "/api/user/login/verify", 200, {
            "success": False, "code": "TWOFA_CODE_INVALID", "message": "code is invalid"})
        status, payload = providers.login(body(verification={"code": "000000"}))
        self.assertEqual(status, 428)
        verify_call = self.fake.calls[-1]
        self.assertEqual(verify_call["body"], {
            "flow_token": "flow-token-value", "method": "2fa", "code": "000000"})

        self.fake.queue("POST", "/api/user/login/verify", 200, login_ok())
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        status, payload = providers.login(body(verification={"code": "123456"}))
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["data"]["user_id"], 42)

    def test_expired_flow_clears_retained_challenge(self):
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, {
            "success": True,
            "data": {"require_verification": True, "flow_token": "flow-token-value", "methods": []},
        })
        self.assertEqual(providers.login(body())[0], 428)
        self.fake.queue("POST", "/api/user/login/verify", 200, {
            "success": False, "code": "AUTH_FLOW_INVALID", "message": "Verification flow expired"})
        status, payload = providers.login(body(verification={"code": "123456"}))
        self.assertEqual(status, 401)
        self.assertEqual(payload["code"], 401)
        self.assertNotIn("challenge", payload)
        self.assertEqual(self.session().pending_flow, "")

        # The next attempt starts a fresh password login.
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, login_ok())
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        self.assertEqual(providers.login(body())[0], 200)
        self.assertEqual(path_of(self.fake.calls[-3]["url"]), "/api/user/login")

    def test_passkey_only_challenge_is_preserved_on_repeat(self):
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, {
            "success": True,
            "data": {
                "require_verification": True, "flow_token": "flow-token-value",
                "methods": [{"method": "passkey", "available": True}],
            },
        })
        status, payload = providers.login(body())
        self.assertEqual(status, 428)
        self.assertEqual(payload["challenge"]["type"], "passkey")
        self.assertEqual(payload["challenge"]["site"], SITE)
        for _ in range(2):
            status, payload = providers.login(body())
            self.assertEqual(status, 428)
            self.assertEqual(payload["challenge"]["type"], "passkey")
        status, payload = providers.login(body(verification={"code": "123456"}))
        self.assertEqual(payload["challenge"]["type"], "passkey")
        # No verification request was sent for a passkey-only account.
        self.assertEqual(len(self.fake.calls), 2)

    def test_turnstile_required_and_single_use(self):
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, {
            "success": False, "message": "Turnstile token is empty"})
        status, payload = providers.login(body())
        self.assertEqual(status, 428)
        self.assertEqual(payload["challenge"], {"type": "turnstile", "operation": "login", "site": SITE})

        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, login_ok())
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        status, payload = providers.login(body(verification={"turnstile": "fresh-token"}))
        self.assertEqual(status, 200, payload)
        self.assertEqual(self.fake.calls[-3]["url"], SITE + "/api/user/login?turnstile=fresh-token")

        # The same response is never sent twice.
        status, payload = providers.login(body(verification={"turnstile": "fresh-token"}))
        self.assertEqual(status, 428)
        self.assertEqual(payload["challenge"]["type"], "turnstile")


class StatusTests(ProviderTestCase):
    def test_status_requires_boolean_envelope_fields(self):
        self.prime_session()
        for queued in (
            (200, {}),
            (200, {"success": "false", "data": {}}),
            (200, {"success": True, "data": {}}),
            (200, {"success": True, "data": {"enabled": "yes"}}),
            (200, {"success": True, "data": {"enabled": True, "stats": {"checked_in_today": "true"}}}),
            (200, []),
        ):
            with self.subTest(queued=queued):
                self.fake.routes.clear()
                self.fake.queue("GET", "/api/user/checkin", *queued)
                status, payload = providers.status(body())
                self.assertEqual(status, 502, payload)
                self.assertEqual(payload["code"], 502)

    def test_checked_in_status_reports_record_without_reset_guess(self):
        self.prime_session()
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status(
            checked=True, records=[{"checkin_date": "2026-12-04", "quota_awarded": 150}]))
        status, payload = providers.status(body())
        self.assertEqual(status, 200, payload)
        data = payload["data"]
        self.assertTrue(data["checked_in"])
        self.assertFalse(data["can_checkin"])
        self.assertEqual(data["amount"], 150)
        self.assertEqual(data["period_key"], "2026-12-04")
        self.assertIsNone(data["next_reset_at"])
        self.assertIsNone(data["timezone"])
        self.assertIsNone(data["checked_in_at"])

    def test_disabled_feature_reports_fact_not_authentication(self):
        self.prime_session()
        self.fake.queue("GET", "/api/user/checkin", 200, {
            "success": False, "message": "Check-in feature is not enabled"})
        status, payload = providers.status(body())
        self.assertEqual(status, 200, payload)
        data = payload["data"]
        self.assertFalse(data["can_checkin"])
        self.assertFalse(data["checked_in"])
        self.assertEqual(data["user_id"], 42)
        self.assertTrue(data["message"])

    def test_unauthorized_status_renews_once_then_retries_the_get(self):
        session = self.prime_session()
        set_cookie({"cookies": session.cookies})
        self.fake.queue("GET", "/api/user/checkin", 401, {"success": False, "message": "unauthorized"})
        self.fake.queue("POST", "/api/user/auth/refresh", 200, login_ok(token="renewed.token.value"))
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        status, payload = providers.status(body())
        self.assertEqual(status, 200, payload)
        refresh_call = [call for call in self.fake.calls if path_of(call["url"]) == "/api/user/auth/refresh"][0]
        self.assertEqual(refresh_call["headers"]["X-Auth-Session"], "sid-42")
        self.assertEqual(refresh_call["headers"]["Origin"], SITE)
        self.assertEqual(session.access_token, "renewed.token.value")
        self.assertEqual(sum(1 for call in self.fake.calls if path_of(call["url"]) == "/api/user/login"), 1)


class RenewalTests(ProviderTestCase):
    def prime_with_cookie(self):
        session = self.prime_session()
        set_cookie({"cookies": session.cookies})
        session.expires_at = time.time() - 1
        return session

    def test_temporary_refresh_failure_keeps_session_and_sends_no_login(self):
        session = self.prime_with_cookie()
        for queued, expected in (
            ((429, {"success": False, "message": "rate limited"}), 429),
            ((500, {"success": False, "message": "boom"}), 502),
            ((200, {"success": False, "code": 429, "message": "slow down"}), 429),
            ((200, {"success": False, "code": 500, "message": "boom"}), 502),
        ):
            with self.subTest(queued=queued):
                self.fake.routes.clear()
                self.fake.calls.clear()
                self.fake.queue("POST", "/api/user/auth/refresh", *queued)
                status, payload = providers.status(body())
                self.assertEqual(status, expected, payload)
                self.assertNotIn("challenge", payload)
                self.assertEqual(len(self.fake.calls), 1)
                self.assertEqual(session.access_token, "access.token.value")

    def test_refresh_identity_mismatch_is_rejected(self):
        session = self.prime_with_cookie()
        for changed in (
            login_ok(sid="other-sid"),
            login_ok(user_id=99),
            {"success": True, "data": {"access_token": "token.value", "session": {"sid": "sid-42"}}},
            {"success": True, "data": {"access_token": "token.value", "user": {"id": 42}}},
        ):
            with self.subTest(changed=changed):
                self.fake.routes.clear()
                self.fake.calls.clear()
                self.fake.queue("POST", "/api/user/auth/refresh", 200, changed)
                status, payload = providers.status(body())
                self.assertEqual(status in (401, 502), True, payload)
                self.assertNotIn("challenge", payload)
                self.assertEqual(len(self.fake.calls), 1)

    def test_refresh_without_refresh_cookie_relogs_in(self):
        session = self.prime_session()
        session.expires_at = time.time() - 1
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, login_ok(token="second.token.value"))
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        status, payload = providers.status(body())
        self.assertEqual(status, 200, payload)
        self.assertEqual(session.access_token, "second.token.value")

    def test_invalid_refresh_cookie_falls_back_to_one_login(self):
        session = self.prime_with_cookie()
        self.fake.queue("POST", "/api/user/auth/refresh", 401, {
            "success": False, "code": "AUTH_REFRESH_INVALID", "message": "invalid refresh"})
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, login_ok(token="fresh.token.value"))
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        status, payload = providers.status(body())
        self.assertEqual(status, 200, payload)
        self.assertEqual(session.access_token, "fresh.token.value")


class CheckinTests(ProviderTestCase):
    def test_checkin_maps_quota_and_never_repeats_the_post(self):
        self.prime_session()
        self.fake.queue("POST", "/api/user/checkin", 200, {
            "success": True, "message": "Check-in successful",
            "data": {"quota_awarded": 175, "checkin_date": "2026-12-05"}})
        status, payload = providers.checkin(body())
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["data"]["amount"], 175)
        self.assertEqual(payload["data"]["period_key"], "2026-12-05")
        self.assertEqual(sum(1 for call in self.fake.calls if path_of(call["url"]) == "/api/user/checkin"), 1)

    def test_duplicate_checkin_is_409_without_replay(self):
        self.prime_session()
        self.fake.queue("POST", "/api/user/checkin", 200, {
            "success": False, "message": "Already checked in today"})
        status, payload = providers.checkin(body())
        self.assertEqual(status, 409, payload)
        self.assertEqual(payload["error"], "ALREADY_CHECKED_IN")
        self.assertEqual(len(self.fake.calls), 3)

    def test_checkin_without_turnstile_returns_login_challenge_operation(self):
        self.prime_session()
        self.fake.queue("POST", "/api/user/checkin", 200, {
            "success": False, "message": "Turnstile token is empty"})
        status, payload = providers.checkin(body())
        self.assertEqual(status, 428)
        self.assertEqual(payload["challenge"], {"type": "turnstile", "operation": "checkin", "site": SITE})
        self.assertEqual(len(self.fake.calls), 3)

    def test_login_and_checkin_turnstile_responses_are_distinct(self):
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, login_ok())
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        status, payload = providers.login(body(verification={"turnstile": "login-token"}))
        self.assertEqual(status, 200, payload)
        self.fake.queue("POST", "/api/user/checkin", 200, {
            "success": True, "data": {"quota_awarded": 100, "checkin_date": "2026-12-05"}})
        status, payload = providers.checkin(body(verification={"turnstile": "checkin-token"}))
        self.assertEqual(status, 200, payload)
        checkin_call = [call for call in self.fake.calls if call["method"] == "POST"
                        and path_of(call["url"]) == "/api/user/checkin"][-1]
        self.assertTrue(checkin_call["url"].endswith("/api/user/checkin?turnstile=checkin-token"))

    def test_ambiguous_checkin_failure_is_not_replayed(self):
        self.prime_session()
        self.fake.queue("POST", "/api/user/checkin", 502, {"code": 502, "message": "gateway lost"})
        status, payload = providers.checkin(body())
        self.assertEqual(status, 502)
        self.assertEqual(sum(1 for call in self.fake.calls if call["method"] == "POST"
                             and path_of(call["url"]) == "/api/user/checkin"), 1)


class ScopeAndSecretTests(ProviderTestCase):
    def test_sessions_are_isolated_per_site_and_credentials(self):
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, login_ok())
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        self.assertEqual(providers.login(body())[0], 200)
        first = self.session()

        other = body(site="https://other.example.test")
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, login_ok(user_id=77, sid="sid-77"))
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        self.assertEqual(providers.login(other)[0], 200)
        self.assertEqual(len(providers._sessions), 2)
        self.assertIsNot(first, self.session())

        # The second site must never reuse the first site's credentials.
        self.assertTrue(all(call["url"].startswith(SITE) or call["url"].startswith("https://other.example.test")
                            for call in self.fake.calls))
        self.assertEqual(first.user_id, 42)

    def test_echoed_long_secret_is_fully_redacted(self):
        self.prime_session()
        long_secret = "L" * 900
        self.fake.queue("GET", "/api/user/checkin", 200, {
            "success": False, "message": f"rejected credential {long_secret} now"})
        status, payload = providers.status(body())
        self.assertEqual(status, 502)
        self.assertNotIn(long_secret[:64], payload["message"])
        self.assertLessEqual(len(payload["message"]), providers.MAX_TEXT)
        self.assertNotIn(PASSWORD, json.dumps(payload))

    def test_password_echo_is_redacted_before_truncation(self):
        self.prime_session()
        padded = "`" * 480 + PASSWORD
        self.fake.queue("GET", "/api/user/checkin", 200, {"success": False, "message": padded})
        status, payload = providers.status(body())
        self.assertEqual(status, 502)
        self.assertNotIn(PASSWORD, payload["message"])

    def test_credentials_never_enter_error_payloads(self):
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, {
            "success": False, "message": f"bad login for {PASSWORD}"})
        for method in (providers.login,):
            status, payload = method(body())
            self.assertEqual(status, 502)
            self.assertNotIn(PASSWORD, json.dumps(payload))
            self.assertNotIn(PASSWORD, payload["message"])

    def test_invalid_requests_are_rejected_before_transport(self):
        for request_body in (
            None, [], "text", {"site": SITE}, {"site": SITE, "username": "", "password": PASSWORD},
            {"site": SITE, "username": USERNAME, "password": ""},
            {"site": SITE, "username": USERNAME, "password": PASSWORD, "verification": "code"},
            {"site": SITE, "username": USERNAME, "password": PASSWORD,
             "verification": {"turnstile": 5}},
            {"site": SITE, "username": USERNAME, "password": PASSWORD,
             "verification": {"password_encrypted": "v1.bad"}},
        ):
            with self.subTest(request_body=request_body):
                status, payload = providers.status(request_body)
                self.assertEqual(status, 400)
                self.assertNotIn(PASSWORD, json.dumps(payload))
        self.assertEqual(self.fake.calls, [])


class TransportTests(unittest.TestCase):
    def test_redirect_is_rejected(self):
        handler = providers._NoRedirect()
        self.assertIsNone(handler.redirect_request(None, None, 302, "Found", {}, "https://evil.test"))

    def test_request_body_limit(self):
        with self.assertRaises(providers.ProviderError) as caught:
            providers.request_json("POST", "https://api.example.test/api/user/login",
                                   body={"password": "x" * (providers.MAX_BODY_BYTES + 1)})
        self.assertEqual(caught.exception.status, 413)

    def test_transport_failures_are_mapped_without_secrets(self):
        import urllib.error

        cases = (
            (urllib.error.URLError(TimeoutError("timed out")), 504),
            (urllib.error.URLError(OSError("ssl handshake failed")), 502),
            (urllib.error.URLError(OSError("connection refused")), 502),
        )
        for error, expected in cases:
            with self.subTest(error=error):
                with patch.object(providers.urllib.request, "build_opener") as opener:
                    opener.return_value.open.side_effect = error
                    with self.assertRaises(providers.ProviderError) as caught:
                        providers.request_json("GET", "https://api.example.test/api/user/self")
                self.assertEqual(caught.exception.status, expected)
                self.assertNotIn("secret", caught.exception.message)

    def test_redirect_status_from_upstream_is_rejected(self):
        class Response:
            def __init__(self, status, body):
                self._status = status
                self._body = body

            def getcode(self):
                return self._status

            def read(self, _limit):
                return self._body

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

        with patch.object(providers.urllib.request, "build_opener") as opener:
            opener.return_value.open.return_value = Response(302, b"{}")
            with self.assertRaises(providers.ProviderError) as caught:
                providers.request_json("GET", "https://api.example.test/api/user/self")
        self.assertEqual(caught.exception.code, "REDIRECT")

    def test_non_json_and_oversized_responses_are_rejected(self):
        class Response:
            def __init__(self, body):
                self._body = body

            def getcode(self):
                return 200

            def read(self, _limit):
                return self._body

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

        for body, code in ((b"<html>ok</html>", "MALFORMED_RESPONSE"),
                           (b"[]", "MALFORMED_RESPONSE"),
                           (b"x" * (providers.MAX_RESPONSE_BYTES + 2), "RESPONSE_TOO_LARGE")):
            with self.subTest(code=code):
                with patch.object(providers.urllib.request, "build_opener") as opener:
                    opener.return_value.open.return_value = Response(body)
                    with self.assertRaises(providers.ProviderError) as caught:
                        providers.request_json("GET", "https://api.example.test/api/user/self")
                self.assertEqual(caught.exception.code, code)


class RouteTests(unittest.TestCase):
    """HTTP wiring for the owned New API routes and static registration."""

    @classmethod
    def setUpClass(cls):
        cls.server = server.CheckinServer(("127.0.0.1", 0))
        cls.worker = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.worker.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.worker.join()

    def setUp(self):
        providers.clear_sessions()
        self.addCleanup(providers.clear_sessions)
        self.fake = FakeUpstream()
        patcher = patch.object(providers, "request_json", self.fake)
        patcher.start()
        self.addCleanup(patcher.stop)

    def request(self, path, method="POST", body=None, headers=None):
        raw = None if body is None else json.dumps(body).encode("utf-8")
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            connection.request(method, path, body=raw, headers=headers or {})
            response = connection.getresponse()
            return response.status, dict(response.getheaders()), json.loads(response.read())
        finally:
            connection.close()

    def test_accounts_script_is_served(self):
        connection = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            connection.request("GET", "/accounts.js")
            response = connection.getresponse()
            body = response.read()
            self.assertEqual(response.status, 200)
            self.assertIn("GatewayAccounts", body)
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
        finally:
            connection.close()

    def test_newapi_routes_require_post_and_reject_non_json(self):
        for path in ("/api/newapi/login", "/api/newapi/status", "/api/newapi/checkin"):
            with self.subTest(path=path):
                status, _, payload = self.request(path, "GET")
                self.assertEqual(status, 405)
                status, _, payload = self.request(path, "POST", None)
                self.assertEqual(status, 400)
                status, _, payload = self.request(path, "POST", [1, 2, 3])
                self.assertEqual(status, 400)
        self.assertEqual(self.fake.calls, [])

    def test_newapi_route_reports_provider_status_and_payload(self):
        self.fake.queue("GET", "/api/user/login/encryption-key", 200, capability())
        status, headers, payload = self.request("/api/newapi/status", body=body())
        self.assertEqual(status, 428)
        self.assertEqual(payload["challenge"]["type"], "password_encryption")
        self.assertNotIn("verification", payload)
        self.assertEqual(headers["Cache-Control"], "no-store")

    def test_newapi_checkin_returns_normalized_amount(self):
        self.fake.queue("GET", "/api/user/login/encryption-key", 404, {})
        self.fake.queue("POST", "/api/user/login", 200, login_ok())
        self.fake.queue("GET", "/api/user/checkin", 200, checkin_status())
        self.fake.queue("POST", "/api/user/checkin", 200, {
            "success": True, "data": {"quota_awarded": 120, "checkin_date": "2026-12-05"}})
        status, _, payload = self.request("/api/newapi/checkin", body=body())
        self.assertEqual(status, 200, payload)
        self.assertEqual(payload["data"]["amount"], 120)
        self.assertEqual(payload["data"]["period_key"], "2026-12-05")

    def test_newapi_route_rejects_foreign_origin(self):
        status, _, payload = self.request("/api/newapi/status", body=body(),
                                          headers={"Origin": "https://evil.test"})
        self.assertEqual(status, 403)
        status, _, payload = self.request("/api/newapi/status", body=body(),
                                          headers={"Host": "evil.test"})
        self.assertEqual(status, 403)
        self.assertEqual(self.fake.calls, [])

    def test_refresh_route_uses_chatflows_helper(self):
        with patch.object(server.chatflows, "request_refresh",
                          return_value=(200, {"code": 0, "data": {"access_token": "a"}})) as helper:
            status, _, payload = self.request("/api/chatflows/refresh", body={"refresh_token": "r.t"})
        self.assertEqual(status, 200)
        self.assertEqual(payload["code"], 0)
        helper.assert_called_once_with("r.t")

    def test_refresh_route_validates_body_and_reports_errors(self):
        for bad in ({"refresh_token": "r.t", "extra": 1}, {}, {"refresh_token": 5}):
            with self.subTest(bad=bad):
                status, _, payload = self.request("/api/chatflows/refresh", body=bad)
                self.assertEqual(status, 400)
                self.assertNotIn("challenge", payload)
        with patch.object(server.chatflows, "request_refresh",
                          side_effect=server.chatflows.RefreshError(401, "Refresh Token 已失效")):
            status, _, payload = self.request("/api/chatflows/refresh", body={"refresh_token": "r.t"})
        self.assertEqual(status, 401)
        self.assertEqual(payload["code"], 401)

    def test_legacy_routes_keep_bearer_contract(self):
        transport = Mock(return_value=(200, {"code": 0, "data": {}}))
        self.server.transport = transport
        self.addCleanup(setattr, self.server, "transport", server.request_upstream)
        status, _, payload = self.request("/api/checkin/status", "GET",
                                          headers={"Authorization": "Bearer test.token.value"})
        self.assertEqual(status, 200)
        transport.assert_called_once_with("GET", "/api/checkin/status", "test.token.value")
        self.assertEqual(payload, {"code": 0, "data": {}})


if __name__ == "__main__":
    unittest.main()
