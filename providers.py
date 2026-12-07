"""In-memory New API account sessions and bounded upstream transport.

Protocol facts come from the read-only reference deployment (D:/My2KProjects/
new-api): POST /api/user/login returns an access token plus a refresh cookie
whose session is renewed by POST /api/user/auth/refresh, and the cookie-session
deployments answer GET /api/user/self. Every account keeps one isolated
in-memory session; nothing here writes credentials to disk, logs or argv.
"""

from __future__ import annotations

import hashlib
import http.cookiejar
import ipaddress
import json
import math
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from typing import Any

MAX_BODY_BYTES = 256 * 1024
MAX_RESPONSE_BYTES = 1024 * 1024
MAX_TEXT = 500
REQUEST_TIMEOUT = 20
USER_AGENT = "GatewayCheckin/1.0"

# Fixed browser crypto profile the reference deployment decrypts. The envelope
# layout itself is `v2.<wrapped key>.<nonce>.<ciphertext+tag>`.
PASSWORD_ENVELOPE_VERSION = "v2"
PASSWORD_ENVELOPE_PATTERN = re.compile(r"v2\.[A-Za-z0-9+/=]{1,4096}\.[A-Za-z0-9+/=]{1,64}\.[A-Za-z0-9+/=]{1,8192}")
TOKEN_PATTERN = re.compile(r"[A-Za-z0-9._~+/=-]{1,8192}")

_TWO_FACTOR = "two_factor"
_PASSKEY = "passkey"
_TURNSTILE = "turnstile"
_PASSWORD_ENCRYPTION = "password_encryption"

# Session-ending messages from the reference deployment. Keyed by the exact
# lower-case upstream text so a reworded message never silently ends a session.
_FLOW_TERMINAL = (
    "auth flow has expired",
    "auth flow has already been consumed",
    "auth flow is invalid",
    "verification flow expired",
)
_FLOW_UNAVAILABLE = (
    "verification method is currently unavailable",
    "requires its dedicated verification flow",
    "no passkey is registered",
)
_CREDENTIAL_TERMINAL = (
    "username or password is incorrect",
    "user has been banned",
    "password login has been disabled by administrator",
    "user is not found",
)
_DUPLICATE_CHECKIN = (
    "already checked in today",
    "already checked in",
    "今天已经签到",
    "今日已经签到",
    "已签到",
)
_DISABLED_CHECKIN = (
    "check-in feature is not enabled",
    "checkin feature is not enabled",
    "签到功能未启用",
    "签到功能未开启",
)


class ProviderError(Exception):
    """A local failure carrying a bounded, secret-free client payload."""

    def __init__(self, status: int, message: str, payload: dict[str, Any] | None = None,
                 *, code: str = ""):
        super().__init__(message)
        self.status = int(status)
        self.message = message
        self.code = code
        self.payload = payload if payload is not None else _failure_payload(self.status, message, code)


def _failure_payload(status: int, message: str, code: str = "") -> dict[str, Any]:
    payload: dict[str, Any] = {"code": int(status), "message": message}
    if code:
        payload["error"] = code
    return payload


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, new_url):
        # Following a redirect could forward a credential to another origin.
        return None


@dataclass
class AccountSession:
    site: str
    username: str
    password: str
    fingerprint: str
    cookies: http.cookiejar.CookieJar = field(default_factory=http.cookiejar.CookieJar)
    lock: threading.RLock = field(default_factory=threading.RLock)
    access_token: str = ""
    token_type: str = "Bearer"
    expires_at: float = 0
    session_id: str = ""
    user_id: Any = None
    email: Any = None
    # Retained verification flow (only while the flow is still usable).
    pending_flow: str = ""
    pending_methods: list[dict[str, Any]] = field(default_factory=list)
    pending_expires_at: Any = None
    pending_passkey: bool = False
    pending_password_key: tuple[str, str] | None = None
    # Single-use human verification responses already sent upstream.
    used_turnstile: list[str] = field(default_factory=list)
    # Turnstile settings discovered on the site's own public pages.
    turnstile_login: bool | None = None
    turnstile_checkin: bool | None = None
    turnstile_expires: str = ""
    page_probed: bool = False


HUMAN_VERIFICATION = 3

_sessions: dict[str, AccountSession] = {}
_sessions_lock = threading.Lock()


# ---------------------------------------------------------------------------
# Site resolution
# ---------------------------------------------------------------------------

def _site_error() -> ProviderError:
    return ProviderError(400, "请填写有效的 New API 站点地址", code="SITE_INVALID")


def normalize_site(value: Any) -> str:
    """Normalize a user-supplied site to scheme://host[:port][/path].

    Mirrors the browser contract: explicit scheme, no embedded credentials, no
    query or fragment, HTTPS unless the host is a loopback development site.
    """
    if not isinstance(value, str):
        raise _site_error()
    if not value or len(value) > 2048 or value != value.strip():
        raise _site_error()
    if any(char <= " " or char == "\x7f" or char in "\u00a0\u3000" for char in value):
        raise _site_error()
    if "\\" in value:
        raise _site_error()
    if not re.match(r"[A-Za-z][A-Za-z0-9+.-]*://", value):
        raise _site_error()
    try:
        parsed = urllib.parse.urlsplit(value)
        port = parsed.port
    except ValueError as error:
        # Unbalanced IPv6 brackets, unknown schemes and bad ports land here.
        raise _site_error() from error
    scheme = parsed.scheme.lower()
    if scheme not in {"https", "http"}:
        raise _site_error()
    if not parsed.netloc or parsed.username is not None or parsed.password is not None:
        raise _site_error()
    if parsed.query or parsed.fragment or "@" in parsed.netloc:
        raise _site_error()
    if port is not None and not 1 <= port <= 65535:
        raise _site_error()
    # urlsplit already rejected unbalanced brackets above; hostname strips
    # IPv6 brackets and lower-cases the registered name.
    host = parsed.hostname
    if not isinstance(host, str) or not host:
        raise _site_error()
    host = host.lower()
    if not _valid_host(host):
        raise _site_error()
    if scheme == "http" and not _is_loopback(host):
        raise ProviderError(400, "仅允许 HTTPS；HTTP 只支持本机回环地址", code="SITE_INSECURE")
    path = parsed.path.rstrip("/")
    if path.lower().endswith("/api"):
        path = path[:-4].rstrip("/")
    if "\\" in path or "//" in path:
        raise _site_error()
    bracketed = f"[{host}]" if ":" in host else host
    netloc = f"{bracketed}:{port}" if port is not None else bracketed
    return urllib.parse.urlunsplit((scheme, netloc, path, "", ""))


def _valid_host(host: str) -> bool:
    if ":" in host:
        try:
            ipaddress.IPv6Address(host)
        except ValueError:
            return False
        return True
    try:
        ipaddress.IPv4Address(host)
        return True
    except ValueError:
        pass
    if len(host) > 253 or host.startswith(".") or host.endswith("."):
        return False
    labels = host.split(".")
    for label in labels:
        if not 1 <= len(label) <= 63:
            return False
        if not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]*[a-z0-9])?", label):
            return False
    return True


def _is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _origin(site: str) -> str:
    parsed = urllib.parse.urlsplit(site)
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, "", "", ""))


def _url(site: str, path: str, query: dict[str, str] | None = None) -> str:
    base = site + path
    return base + ("?" + urllib.parse.urlencode(query) if query else "")


def fetch_page(url: str) -> str:
    """Fetch one short public page through the same bounded transport.

    Used only for optional discovery on the site's own pages. A missing page or
    a transport failure yields an empty string; nothing here sends credentials.
    """
    request = urllib.request.Request(url, headers={"Accept": "text/html", "User-Agent": USER_AGENT})
    opener = urllib.request.build_opener(_NoRedirect())
    try:
        with opener.open(request, timeout=REQUEST_TIMEOUT) as response:
            status = response.getcode()
            raw = response.read(MAX_RESPONSE_BYTES + 1)
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, OSError):
        return ""
    if status != 200 or len(raw) > MAX_RESPONSE_BYTES:
        return ""
    return raw.decode("utf-8", "replace")


# ---------------------------------------------------------------------------
# Transport
# ---------------------------------------------------------------------------

def request_json(
    method: str,
    url: str,
    *,
    headers: dict[str, str] | None = None,
    body: dict[str, Any] | None = None,
    cookies: http.cookiejar.CookieJar | None = None,
) -> tuple[int, dict[str, Any]]:
    """Verified-TLS request with bounded bodies, no redirects, no retries."""
    encoded = None
    if body is not None:
        encoded = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(encoded) > MAX_BODY_BYTES:
            raise ProviderError(413, "New API 请求体超过大小限制", code="REQUEST_TOO_LARGE")
    request_headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        **(headers or {}),
    }
    request = urllib.request.Request(url, data=encoded, headers=request_headers, method=method)
    handlers: list[Any] = [_NoRedirect()]
    if cookies is not None:
        handlers.append(urllib.request.HTTPCookieProcessor(cookies))
    opener = urllib.request.build_opener(*handlers)
    try:
        try:
            response = opener.open(request, timeout=REQUEST_TIMEOUT)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            status = response.getcode()
            raw = response.read(MAX_RESPONSE_BYTES + 1)
    except urllib.error.URLError as error:
        reason = getattr(error, "reason", None)
        if isinstance(reason, TimeoutError) or "timed out" in str(reason).lower():
            raise ProviderError(504, "New API 请求超时，请先重新查询状态", code="TIMEOUT") from error
        if isinstance(reason, OSError) and "ssl" in repr(reason).lower():
            raise ProviderError(502, "New API 站点 HTTPS 证书校验失败", code="TLS_FAILURE") from error
        raise ProviderError(502, "无法连接 New API 站点", code="NETWORK") from error
    except TimeoutError as error:
        raise ProviderError(504, "New API 请求超时，请先重新查询状态", code="TIMEOUT") from error
    except OSError as error:
        raise ProviderError(502, "New API 网络请求失败", code="NETWORK") from error
    if 300 <= status < 400:
        raise ProviderError(502, "New API 站点返回重定向，已拒绝跟随", code="REDIRECT")
    if len(raw) > MAX_RESPONSE_BYTES:
        raise ProviderError(502, "New API 响应超过大小限制", code="RESPONSE_TOO_LARGE")
    try:
        payload = json.loads(raw)
    except (ValueError, UnicodeError) as error:
        raise ProviderError(502, f"New API 返回无效 JSON（HTTP {status}）", code="MALFORMED_RESPONSE") from error
    if not isinstance(payload, dict):
        raise ProviderError(502, f"New API 响应格式无效（HTTP {status}）", code="MALFORMED_RESPONSE")
    return status, payload


# ---------------------------------------------------------------------------
# Message handling
# ---------------------------------------------------------------------------

def _requires_encryption(payload: dict[str, Any]) -> bool:
    """True only for the reference deployment's missing-encryption rejection.

    It answers "Invalid parameters" when `password` arrives while
    PASSWORD_LOGIN_ENCRYPTION_ENABLED is on and the encrypted pair is absent.
    """
    message = payload.get("message")
    return (payload.get("success") is False and isinstance(message, str)
            and message.strip().lower() == "invalid parameters")


def _safe_message(value: Any, session: AccountSession | None = None) -> str:
    """Redact the account's full secrets first, then bound the length."""
    text = value.strip() if isinstance(value, str) and value.strip() else ""
    if session is not None:
        secrets = [session.password, session.access_token, session.pending_flow]
        secrets.extend(cookie.value for cookie in session.cookies)
        secrets.extend(session.used_turnstile)
        for secret in secrets:
            if secret and len(secret) >= 4:
                text = text.replace(secret, "[已隐藏]")
        # Never echo a long unbroken secret-looking token.
        text = re.sub(r"[A-Za-z0-9._~+/=-]{64,}", "[已隐藏]", text)
    if not text:
        return "New API 请求失败"
    if len(text) > MAX_TEXT:
        return text[:MAX_TEXT - 1] + "…"
    return text


def _normalized_message(payload: dict[str, Any]) -> str:
    message = payload.get("message")
    return message.strip().lower() if isinstance(message, str) else ""


def _matches(message: str, markers: tuple[str, ...]) -> bool:
    return any(marker in message for marker in markers)


def _data(payload: dict[str, Any]) -> dict[str, Any]:
    data = payload.get("data")
    return data if isinstance(data, dict) else {}


def _upstream_ok(payload: dict[str, Any]) -> bool:
    """Require the reference deployment's explicit success envelope."""
    return payload.get("success") is True


def _code_status(code: Any) -> int | None:
    if isinstance(code, bool):
        return None
    if isinstance(code, int) and 400 <= code <= 599:
        return code
    return None


def _retryable(payload: dict[str, Any]) -> bool:
    code = payload.get("code")
    if isinstance(code, str) and code:
        # Bounded reference codes such as TWOFA_CODE_INVALID.
        return True
    return _code_status(code) is not None


def _api_failure(payload: dict[str, Any], session: AccountSession | None = None) -> ProviderError:
    status = _code_status(payload.get("code")) or 502
    return ProviderError(status, _safe_message(payload.get("message"), session))


def _turnstile_failure(payload: dict[str, Any]) -> bool:
    message = _normalized_message(payload)
    return "turnstile" in message and _matches(
        message, ("empty", "failed", "invalid", "verification", "refresh and try again"))


# ---------------------------------------------------------------------------
# Session storage
# ---------------------------------------------------------------------------

def _session_key(site: str, username: str, password: str) -> tuple[str, str]:
    serialized = json.dumps([site, username, password], ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    fingerprint = hashlib.sha256(serialized).hexdigest()
    return f"{site}\0{username}\0{fingerprint}", fingerprint


def _get_session(site: str, username: str, password: str) -> AccountSession:
    key, fingerprint = _session_key(site, username, password)
    with _sessions_lock:
        session = _sessions.get(key)
        if session is None:
            session = AccountSession(site, username, password, fingerprint)
            _sessions[key] = session
        return session


def _cookie_value(session: AccountSession, name: str) -> str:
    for cookie in session.cookies:
        if cookie.name == name and cookie.value:
            return cookie.value
    return ""


def _has_cookie_session(session: AccountSession) -> bool:
    return bool(_cookie_value(session, "new_api_refresh") or _cookie_value(session, "session"))


def _reset_authentication(session: AccountSession) -> None:
    session.access_token = ""
    session.token_type = "Bearer"
    session.expires_at = 0
    session.session_id = ""
    session.user_id = None
    session.email = None


def _clear_pending(session: AccountSession) -> None:
    session.pending_flow = ""
    session.pending_methods = []
    session.pending_expires_at = None
    session.pending_passkey = False


# ---------------------------------------------------------------------------
# Headers
# ---------------------------------------------------------------------------

def _headers(session: AccountSession, *, refresh: bool = False) -> dict[str, str]:
    headers = {
        "Origin": _origin(session.site),
        "Referer": session.site + "/",
        "X-Requested-With": "XMLHttpRequest",
    }
    if refresh:
        # The reference deployment protects this cookie endpoint with the
        # upstream origin and the session identifier header.
        if session.session_id:
            headers["X-Auth-Session"] = session.session_id
        return headers
    if session.access_token:
        headers["Authorization"] = f"{session.token_type or 'Bearer'} {session.access_token}"
        if session.session_id:
            headers["X-Auth-Session"] = session.session_id
        if session.user_id is not None and not _has_cookie_session(session):
            # Cookie-session deployments read the user id from this header.
            headers["New-Api-User"] = str(session.user_id)
    return headers


def _call(session: AccountSession, method: str, path: str, body: dict[str, Any] | None = None,
          query: dict[str, str] | None = None, *, refresh: bool = False) -> tuple[int, dict[str, Any]]:
    return request_json(
        method, _url(session.site, path, query), headers=_headers(session, refresh=refresh),
        body=body, cookies=session.cookies,
    )


# ---------------------------------------------------------------------------
# Challenge plumbing
# ---------------------------------------------------------------------------

def _challenge(challenge: dict[str, Any], message: str) -> ProviderError:
    payload = {"code": 428, "message": message, "challenge": challenge}
    return ProviderError(428, message, payload)


def _two_factor_challenge(session: AccountSession) -> dict[str, Any]:
    return {
        "type": _TWO_FACTOR,
        "methods": [dict(item) for item in session.pending_methods],
        "expires_at": session.pending_expires_at,
        "site": session.site,
    }


def _passkey_challenge(session: AccountSession) -> dict[str, Any]:
    return {"type": _PASSKEY, "site": session.site}


def _pending_challenge(session: AccountSession) -> dict[str, Any]:
    """Rebuild the retained challenge so a repeat query never coerces a type."""
    if session.pending_passkey:
        return _passkey_challenge(session)
    return _two_factor_challenge(session)


def _fetch_turnstile_page() -> str:  # pragma: no cover - patched in tests
    return ""


def _turnstile_challenge(session: AccountSession, operation: str) -> dict[str, Any]:
    challenge: dict[str, Any] = {"type": _TURNSTILE, "operation": operation, "site": session.site}
    if operation == "login":
        known = session.turnstile_login
    else:
        known = session.turnstile_checkin
    if known is not None:
        challenge["required"] = known
    if session.turnstile_expires:
        # Turnstile responses are bounded by the site's own widget lifetime; no
        # server clock is invented when the page does not publish one.
        challenge["response_expires_at"] = session.turnstile_expires
    return challenge


def _probe_turnstile(session: AccountSession) -> None:
    """Read the site's public pages for its Turnstile settings.

    The reference deployment embeds `turnstile_check: true` and
    `turnstile_checkin_check: true` in its rendered console state. Discovery is
    best effort: pages that cannot be read simply add no metadata.
    """
    if session.page_probed:
        return
    session.page_probed = True
    page = fetch_page(session.site + "/")
    for field, attribute in (("turnstile_login", "turnstile_check"),
                             ("turnstile_checkin", "turnstile_checkin_check")):
        if getattr(session, field) is not None:
            continue
        match = re.search(attribute + r'"\s*:\s*(true|false)', page)
        if match is not None:
            setattr(session, field, match.group(1) == "true")


def _record_pending(session: AccountSession, data: dict[str, Any]) -> None:
    flow = data.get("flow_token")
    session.pending_flow = flow if isinstance(flow, str) and 0 < len(flow) <= 4096 else ""
    methods = data.get("methods")
    session.pending_methods = [
        {"method": item["method"], "available": item.get("available") is True,
         **({"reason": item["reason"][:200]} if isinstance(item.get("reason"), str) else {})}
        for item in methods
        if isinstance(item, dict) and isinstance(item.get("method"), str)
    ] if isinstance(methods, list) else []
    session.pending_expires_at = data.get("expires_at")
    available = [item["method"] for item in session.pending_methods if item["available"]]
    session.pending_passkey = bool(available) and all(method == _PASSKEY for method in available)


def _raise_pending(session: AccountSession) -> None:
    if session.pending_passkey:
        raise _challenge(_passkey_challenge(session),
                         "此站点仅支持 Passkey；请在站点原始域名完成验证，本地页面不会显示已登录状态")
    raise _challenge(_two_factor_challenge(session), "站点要求完成两步验证")


def _take_turnstile(session: AccountSession, verification: dict[str, Any] | None, operation: str) -> str | None:
    """Validate and consume one user-supplied Turnstile response."""
    if not verification or "turnstile" not in verification:
        return None
    value = verification.get("turnstile")
    if not isinstance(value, str) or not value.strip() or len(value) > 4096:
        raise ProviderError(400, "Turnstile 验证结果无效")
    value = value.strip()
    if value in session.used_turnstile:
        raise _challenge(_turnstile_challenge(session, operation), "该人机验证结果已使用，请在站点原始页面重新验证")
    session.used_turnstile.append(value)
    del session.used_turnstile[:-HUMAN_VERIFICATION]
    return value


# ---------------------------------------------------------------------------
# Login, verification and renewal
# ---------------------------------------------------------------------------

def _encryption_capability(session: AccountSession) -> tuple[str, str] | None:
    """Read the optional password-encryption capability.

    Only a genuinely missing endpoint (404/405) allows plaintext login. A
    network failure, a redirect or a malformed body is reported instead of
    silently downgrading the transport.
    """
    status, payload = _call(session, "GET", "/api/user/login/encryption-key")
    data = _data(payload)
    if _upstream_ok(payload) and isinstance(data.get("enabled"), bool):
        if not data["enabled"]:
            return None
        kid = data.get("kid")
        public_key = data.get("public_key")
        if not isinstance(kid, str) or not 0 < len(kid) <= 256:
            raise ProviderError(502, "New API 密码加密密钥编号无效")
        if not isinstance(public_key, str) or not public_key.startswith("-----BEGIN PUBLIC KEY-----") \
                or len(public_key) > 16384:
            raise ProviderError(502, "New API 密码加密公钥无效")
        return kid, public_key
    if status in (404, 405):
        # Conventional deployment without the capability endpoint.
        return None
    if status >= 500:
        raise ProviderError(502, f"New API 密码加密能力查询失败（HTTP {status}）")
    raise ProviderError(502, f"New API 密码加密能力响应无效（HTTP {status}）")


def _password_payload(session: AccountSession, verification: dict[str, Any] | None,
                      capability: tuple[str, str] | None) -> dict[str, Any]:
    encrypted = verification.get("password_encrypted") if verification else None
    key_id = verification.get("encryption_key_id") if verification else None
    if encrypted is not None or key_id is not None:
        if not isinstance(encrypted, str) or not PASSWORD_ENVELOPE_PATTERN.fullmatch(encrypted):
            raise ProviderError(400, "加密密码格式无效，请重新查询后再试")
        if not isinstance(key_id, str) or not 0 < len(key_id) <= 256:
            raise ProviderError(400, "加密密钥编号无效，请重新查询后再试")
        session.pending_password_key = (key_id, encrypted)
        return {"password_encrypted": encrypted, "encryption_key_id": key_id}
    if capability is not None:
        kid, public_key = capability
        session.pending_password_key = (kid, "")
        raise _challenge({"type": _PASSWORD_ENCRYPTION, "kid": kid, "public_key": public_key},
                         "站点要求使用浏览器加密密码")
    return {"password": session.password}


def _login(session: AccountSession, verification: dict[str, Any] | None) -> None:
    if session.pending_flow:
        _verify_pending(session, verification)
        return
    _probe_turnstile(session)
    capability = _encryption_capability(session)
    turnstile = _take_turnstile(session, verification, "login")
    login_body: dict[str, Any] = {"username": session.username}
    login_body.update(_password_payload(session, verification, capability))
    query = {"turnstile": turnstile} if turnstile else None
    status, payload = _call(session, "POST", "/api/user/login", login_body, query)
    if _turnstile_failure(payload):
        raise _challenge(_turnstile_challenge(session, "login"),
                         "站点要求登录人机验证，请在站点原始页面完成")
    if not _upstream_ok(payload):
        if capability is None and _requires_encryption(payload):
            # The deployment enforces encryption even though its capability
            # endpoint answered 404/405; never fall back to plaintext again.
            raise ProviderError(502, "站点要求加密密码但未提供加密公钥，无法登录", code="ENCRYPTION_REQUIRED")
        if _matches(_normalized_message(payload), _CREDENTIAL_TERMINAL):
            _reset_authentication(session)
        raise _api_failure(payload, session)
    data = _data(payload)
    if data.get("require_verification") is True:
        _record_pending(session, data)
        if not session.pending_flow:
            raise ProviderError(502, "New API 登录挑战缺少流程凭据")
        _raise_pending(session)
    _adopt_login(session, data)


def _verify_pending(session: AccountSession, verification: dict[str, Any] | None) -> None:
    if session.pending_passkey:
        # Passkeys stay bound to the original domain; a local page cannot
        # imitate them, so the challenge is repeated without any request.
        _raise_pending(session)
    code = verification.get("code") if verification else None
    if not isinstance(code, str) or not code.strip() or len(code) > 128:
        _raise_pending(session)
    status, payload = _call(session, "POST", "/api/user/login/verify", {
        "flow_token": session.pending_flow, "method": "2fa", "code": code.strip(),
    })
    if _turnstile_failure(payload):
        raise _challenge(_turnstile_challenge(session, "login"), "站点要求登录人机验证，请在站点原始页面完成")
    if not _upstream_ok(payload):
        message = _normalized_message(payload)
        if _matches(message, _FLOW_TERMINAL):
            # Expired, consumed or unusable: the next attempt starts fresh.
            _clear_pending(session)
            raise ProviderError(401, "登录验证已失效，请重新提交密码登录", code="VERIFICATION_EXPIRED")
        if _matches(message, _FLOW_UNAVAILABLE):
            _clear_pending(session)
            raise _challenge(_two_factor_challenge(session),
                             _safe_message(payload.get("message"), session))
        if _retryable(payload):
            # A wrong code leaves the flow usable for another attempt.
            raise _challenge(_two_factor_challenge(session), _safe_message(payload.get("message"), session))
        raise _api_failure(payload, session)
    _clear_pending(session)
    session.pending_password_key = None
    _adopt_login(session, _data(payload))


def _identity(data: dict[str, Any]) -> tuple[str, str]:
    session_data = data.get("session") if isinstance(data.get("session"), dict) else {}
    user = data.get("user") if isinstance(data.get("user"), dict) else {}
    sid = session_data.get("sid") if isinstance(session_data.get("sid"), str) else ""
    user_id = user.get("id", data.get("user_id"))
    return sid, str(user_id) if isinstance(user_id, (int, str)) and not isinstance(user_id, bool) else ""


def _adopt_login(session: AccountSession, data: dict[str, Any]) -> None:
    access_token = data.get("access_token")
    if isinstance(access_token, str) and TOKEN_PATTERN.fullmatch(access_token):
        session.access_token = access_token
    token_type = data.get("token_type")
    session.token_type = token_type if isinstance(token_type, str) and token_type.strip() else "Bearer"
    expires = data.get("access_expires_at")
    session.expires_at = float(expires) if isinstance(expires, (int, float)) and not isinstance(expires, bool) \
        and math.isfinite(expires) else 0
    sid, user_id = _identity(data)
    if sid:
        session.session_id = sid
    user = data.get("user") if isinstance(data.get("user"), dict) else {}
    if user.get("id") is not None and not isinstance(user.get("id"), bool):
        session.user_id = user.get("id")
    elif data.get("user_id") is not None and not isinstance(data.get("user_id"), bool):
        session.user_id = data.get("user_id")
    if isinstance(user.get("email"), str):
        session.email = user["email"][:254]
    elif isinstance(data.get("email"), str):
        session.email = data["email"][:254]


def _refresh(session: AccountSession) -> bool:
    """Renew the customized JWT session through its refresh cookie.

    Returns True when the session was renewed. Session-invalidating failures
    return False so the caller may log in again; temporary failures raise so a
    rate limit or outage never turns into a second credential submission.
    """
    if not _cookie_value(session, "new_api_refresh"):
        return False
    expected_sid = session.session_id
    expected_user = str(session.user_id) if session.user_id is not None else ""
    if not expected_sid or not expected_user:
        # Without a known identity the renewed session cannot be verified.
        return False
    status, payload = _call(session, "POST", "/api/user/auth/refresh", {}, refresh=True)
    if not _upstream_ok(payload):
        code = payload.get("code")
        numeric = code if isinstance(code, int) and not isinstance(code, bool) else None
        if status in (429, 503) or numeric in (429, 503) or status >= 500 or (numeric is not None and numeric >= 500):
            # A rate limit or outage must not become a second credential
            # submission; the existing session stays intact.
            raise ProviderError(429 if status == 429 or numeric == 429 else 502,
                                "New API 续期请求暂时不可用，请稍后再试", code="REFRESH_UNAVAILABLE")
        return False
    data = _data(payload)
    sid, user_id = _identity(data)
    if not sid or not user_id:
        raise ProviderError(502, "New API 续期响应缺少会话或账号身份", code="REFRESH_MALFORMED")
    if sid != expected_sid or user_id != expected_user:
        raise ProviderError(401, "New API 续期后的会话身份不匹配", code="REFRESH_IDENTITY_MISMATCH")
    previous_token = session.access_token
    _adopt_login(session, data)
    if not session.access_token:
        raise ProviderError(502, "New API 续期响应缺少访问令牌", code="REFRESH_MALFORMED")
    if str(session.user_id) != expected_user or session.session_id != expected_sid:
        session.access_token = previous_token
        raise ProviderError(401, "New API 续期后的会话身份不匹配", code="REFRESH_IDENTITY_MISMATCH")
    return True


def _expiring(session: AccountSession) -> bool:
    return bool(session.access_token) and bool(session.expires_at) and session.expires_at <= time.time() + 15


def _renew_or_relogin(session: AccountSession, verification: dict[str, Any] | None) -> None:
    if _expiring(session) or (not session.access_token and _has_cookie_session(session)):
        if _refresh(session):
            return
        # A confirmed invalid renewal ends the session before a new login.
        _reset_authentication(session)
    if not session.access_token and not _has_cookie_session(session):
        _login(session, verification)


def _authenticated(session: AccountSession, verification: dict[str, Any] | None) -> None:
    if session.pending_flow:
        _login(session, verification)
        return
    _renew_or_relogin(session, verification)


# ---------------------------------------------------------------------------
# Status
# ---------------------------------------------------------------------------

def _number(value: Any) -> int | float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return value


def _self_identity(session: AccountSession) -> None:
    """Read the verified identity from GET /api/user/self.

    The customized deployment answers from the dashboard session; conventional
    cookie deployments need the legacy user header, which `_headers` adds once
    the id is known.
    """
    if session.user_id is not None:
        return
    status, payload = _call(session, "GET", "/api/user/self")
    if status == 404:
        return
    if not _upstream_ok(payload):
        if _code_status(payload.get("code")) == 401 or status == 401:
            return
        message = _normalized_message(payload)
        if _matches(message, _FLOW_TERMINAL):
            return
        raise _api_failure(payload, session)
    data = _data(payload)
    user = data.get("user") if isinstance(data.get("user"), dict) else data
    user_id = user.get("id")
    if user_id is None or isinstance(user_id, bool) or not str(user_id).isdigit() or int(user_id) <= 0:
        raise ProviderError(502, "New API 账号信息缺少有效 ID")
    session.user_id = int(user_id)
    if isinstance(user.get("email"), str):
        session.email = user["email"][:254]
    if isinstance(user.get("username"), str):
        session.username = session.username or user["username"]


def _status(session: AccountSession, verification: dict[str, Any] | None) -> dict[str, Any]:
    _authenticated(session, verification)
    status, payload = _call(session, "GET", "/api/user/checkin")
    if status == 401:
        if _refresh(session):
            # This is a GET, so exactly one retry is safe after renewal.
            status, payload = _call(session, "GET", "/api/user/checkin")
        else:
            _reset_authentication(session)
            _login(session, verification)
            status, payload = _call(session, "GET", "/api/user/checkin")
    if not _upstream_ok(payload):
        message = _normalized_message(payload)
        if _matches(message, _DISABLED_CHECKIN):
            # A disabled feature is a fact, not a login failure. The identity
            # comes from the session, `user` remains null without a login.
            if not session.access_token and not _has_cookie_session(session):
                return _normalized_status(session, {}, enabled=False,
                                          message=_safe_message(payload.get("message"), session))
            _self_identity(session)
            return _normalized_status(session, {}, enabled=False,
                                      message=_safe_message(payload.get("message"), session))
        if _turnstile_failure(payload):
            raise _challenge(_turnstile_challenge(session, "login"), "站点要求登录人机验证，请在站点原始页面完成")
        if _matches(message, _CREDENTIAL_TERMINAL) or status == 401:
            _reset_authentication(session)
        raise _api_failure(payload, session)
    data = _data(payload)
    if not isinstance(data.get("enabled"), bool):
        raise ProviderError(502, "New API 签到状态响应缺少 enabled 布尔字段", code="MALFORMED_RESPONSE")
    _self_identity(session)
    return _normalized_status(session, data, enabled=data["enabled"])


def _normalized_status(session: AccountSession, source: dict[str, Any], *, enabled: bool,
                       message: str | None = None) -> dict[str, Any]:
    stats = source.get("stats") if isinstance(source.get("stats"), dict) else {}
    checked_value = stats.get("checked_in_today")
    if checked_value is not None and not isinstance(checked_value, bool):
        raise ProviderError(502, "New API 签到状态缺少有效的今日签到字段", code="MALFORMED_RESPONSE")
    checked = checked_value is True
    records = stats.get("records") if isinstance(stats.get("records"), list) else []
    valid_records = [item for item in records if isinstance(item, dict)]
    latest = max(valid_records, key=lambda item: str(item.get("checkin_date", "")), default={})
    period_key = latest.get("checkin_date")
    amount = _number(latest.get("quota_awarded")) if checked else None
    result: dict[str, Any] = {
        "user_id": session.user_id,
        "email": session.email,
        "balance": None,
        "amount": amount,
        "can_checkin": enabled and not checked,
        "checked_in": checked,
        "checkin_enabled": enabled,
        "period_key": period_key if checked and isinstance(period_key, str) and len(period_key) <= 32 else None,
        "checked_in_at": None,
        "next_reset_at": None,
        "timezone": None,
        "reward_min": _number(source.get("min_quota")),
        "reward_max": _number(source.get("max_quota")),
    }
    if not enabled:
        result["can_checkin"] = False
        result["message"] = message or "站点签到功能当前未启用"
    return result


# ---------------------------------------------------------------------------
# Check-in
# ---------------------------------------------------------------------------

def _checkin(session: AccountSession, verification: dict[str, Any] | None) -> dict[str, Any]:
    _authenticated(session, verification)
    _probe_turnstile(session)
    turnstile = _take_turnstile(session, verification, "checkin")
    status, payload = _call(session, "POST", "/api/user/checkin", {},
                            {"turnstile": turnstile} if turnstile else None)
    if _turnstile_failure(payload):
        raise _challenge(_turnstile_challenge(session, "checkin"),
                         "站点要求签到人机验证，请在站点原始页面完成")
    if payload.get("success") is False:
        message = _normalized_message(payload)
        if _matches(message, _DISABLED_CHECKIN):
            raise ProviderError(409, _safe_message(payload.get("message"), session), code="CHECKIN_DISABLED")
        if _matches(message, _DUPLICATE_CHECKIN):
            # The reference deployment answers a duplicate with success:false
            # and HTTP 200. Report it as 409 and never replay the POST.
            raise ProviderError(409, "本轮已签到，无需重复签到", code="ALREADY_CHECKED_IN")
        if _matches(message, _CREDENTIAL_TERMINAL):
            _reset_authentication(session)
        error = _api_failure(payload, session)
        if status == 401 and session.access_token:
            # Renew credentials for a later manual attempt; the POST itself is
            # never replayed because its outcome is unknown.
            error = ProviderError(401, error.message, error.payload)
            try:
                _refresh(session)
            except ProviderError:
                pass
        raise error
    if not _upstream_ok(payload):
        raise _api_failure(payload, session)
    data = _data(payload)
    # controller/checkin.go returns `quota_awarded` and `checkin_date`.
    amount = _number(data.get("quota_awarded"))
    if amount is None:
        amount = _number(data.get("amount"))
    period_key = data.get("checkin_date")
    return {
        "amount": amount,
        "quota_awarded": amount,
        "period_key": period_key if isinstance(period_key, str) and len(period_key) <= 32 else None,
        "checkin_date": period_key if isinstance(period_key, str) and len(period_key) <= 32 else None,
        "user_id": session.user_id,
        "email": session.email,
    }


# ---------------------------------------------------------------------------
# Public entry points
# ---------------------------------------------------------------------------

def _parse_request(body: Any) -> tuple[dict[str, Any] | None, AccountSession]:
    if not isinstance(body, dict):
        raise ProviderError(400, "请求 JSON 必须是对象")
    site = normalize_site(body.get("site"))
    username = body.get("username")
    password = body.get("password")
    if not isinstance(username, str) or not username or len(username) > 8192:
        raise ProviderError(400, "请填写有效的 New API 用户名")
    if not isinstance(password, str) or not password or len(password) > 8192:
        raise ProviderError(400, "请填写有效的 New API 密码")
    verification = body.get("verification")
    if verification is not None:
        if not isinstance(verification, dict) or len(verification) > 8:
            raise ProviderError(400, "验证字段格式无效")
        cleaned: dict[str, Any] = {}
        for key in ("code", "turnstile", "password_encrypted", "encryption_key_id"):
            if key in verification:
                value = verification[key]
                if not isinstance(value, str) or len(value) > 16384:
                    raise ProviderError(400, "验证字段格式无效")
                cleaned[key] = value
        verification = cleaned
    return verification, _get_session(site, username, password)


def _execute(body: Any, work) -> tuple[int, dict[str, Any]]:
    try:
        verification, session = _parse_request(body)
    except ProviderError as error:
        return error.status, error.payload
    with session.lock:
        try:
            return 200, {"code": 0, "data": work(session, verification)}
        except ProviderError as error:
            return error.status, error.payload


def login(body: Any) -> tuple[int, dict[str, Any]]:
    """Complete a password login (or a retained verification) and report status."""
    return _execute(body, _status)


def status(body: Any) -> tuple[int, dict[str, Any]]:
    return _execute(body, _status)


def checkin(body: Any) -> tuple[int, dict[str, Any]]:
    return _execute(body, _checkin)


def clear_sessions() -> None:
    """Test helper; production sessions live only as long as the process."""
    with _sessions_lock:
        _sessions.clear()


__all__ = [
    "ProviderError", "normalize_site", "login", "status", "checkin", "clear_sessions",
    "request_json", "PASSWORD_ENVELOPE_PATTERN",
]
