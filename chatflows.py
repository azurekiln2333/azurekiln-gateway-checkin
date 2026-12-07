"""Fixed-destination login and renewal for the provider's documented credentials."""

import json
import re
import shutil
import subprocess


REFRESH_URL = "https://ai.chatflowsai.com/api/v1/auth/refresh"
LOGIN_URL = "https://ai.chatflowsai.com/api/v1/auth/login"
LOGIN_2FA_URL = "https://ai.chatflowsai.com/api/v1/auth/login/2fa"
MAX_RESPONSE_BYTES = 1024 * 1024
MAX_MESSAGE_CHARS = 200
TOKEN_PATTERN = re.compile(r"[A-Za-z0-9._~-]{1,8192}")
EMAIL_PATTERN = re.compile(r"[^\s@]{1,64}@[^\s@]{1,189}")
TOTP_PATTERN = re.compile(r"[0-9]{6,8}")
CONTROL_PATTERN = re.compile(r"[\x00-\x1f\x7f]")


class RefreshError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


class LoginError(RefreshError):
    """A login failure whose message never contains the submitted secrets."""


def _valid_token(value):
    return isinstance(value, str) and TOKEN_PATTERN.fullmatch(value) is not None


def request_refresh(refresh_token):
    """Rotate an independently supplied refresh token; never retry the request."""
    if not _valid_token(refresh_token):
        raise RefreshError(400, "请填写有效的 Refresh Token；访问 Token 不能替代刷新凭据")
    curl = shutil.which("curl.exe") or shutil.which("curl")
    if not curl:
        raise RefreshError(503, "未找到 curl，请安装 curl 并加入 PATH 后重启服务")
    # --config stdin carries the entire secret JSON body. No token is in argv,
    # a URL, a cookie file, stderr, or our own error messages.
    body = json.dumps({"refresh_token": refresh_token}, separators=(",", ":"))
    config = "data = " + json.dumps(body) + "\n"
    command = [
        curl, "-q", "--silent", "--show-error", "--config", "-",
        "--proto", "=https", "--connect-timeout", "8", "--max-time", "20",
        "--max-filesize", str(MAX_RESPONSE_BYTES), "--request", "POST",
        "--header", "Accept: application/json",
        "--header", "Content-Type: application/json",
        "--header", "Origin: https://ai.chatflowsai.com",
        "--header", "X-User-UI-Request: 1",
        "--write-out", "\n%{http_code}", REFRESH_URL,
    ]
    try:
        result = subprocess.run(
            command, input=config.encode("ascii"), capture_output=True,
            timeout=25, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired as error:
        raise RefreshError(504, "续期请求超时，请重新登录官网获取凭据") from error
    except OSError as error:
        raise RefreshError(502, "无法启动 curl，请检查本机 curl 是否可用") from error
    if result.returncode:
        status = 504 if result.returncode == 28 else 502
        raise RefreshError(status, "续期连接失败，请检查网络后重新登录官网获取凭据")
    raw, separator, status_text = result.stdout.rpartition(b"\n")
    if not separator or not re.fullmatch(rb"[1-5][0-9]{2}", status_text):
        raise RefreshError(502, "续期服务返回了无效的 HTTP 响应")
    status = int(status_text)
    if 300 <= status < 400:
        raise RefreshError(502, "续期服务要求重定向，请重新登录官网获取凭据")
    if len(raw) > MAX_RESPONSE_BYTES:
        raise RefreshError(502, "续期响应超过大小限制")
    if status in {400, 401, 403}:
        raise RefreshError(401, "Refresh Token 已失效，请登录官网重新获取两种凭据")
    if status == 429:
        raise RefreshError(429, "续期请求过于频繁，请稍后再试")
    if not 200 <= status < 300:
        raise RefreshError(502, "续期服务请求失败，请稍后再试")
    try:
        payload = json.loads(raw)
    except (ValueError, UnicodeError) as error:
        raise RefreshError(502, "续期服务返回了无效 JSON") from error
    if not isinstance(payload, dict) or type(payload.get("code")) is not int:
        raise RefreshError(502, "续期响应格式不正确")
    if payload["code"] != 0:
        status = 401 if payload["code"] in {400, 401, 403} else 502
        raise RefreshError(status, "续期失败，请登录官网重新获取访问和刷新凭据")
    data = payload.get("data")
    if not isinstance(data, dict) or not _valid_token(data.get("access_token")) or not _valid_token(data.get("refresh_token")):
        raise RefreshError(502, "续期响应缺少有效的访问或刷新凭据")
    expires_in = data.get("expires_in")
    if type(expires_in) is not int or expires_in <= 0 or expires_in > 315360000:
        raise RefreshError(502, "续期响应缺少有效的到期时间")
    token_type = data.get("token_type", "Bearer")
    if not isinstance(token_type, str) or token_type.lower() != "bearer":
        raise RefreshError(502, "续期响应的凭据类型不支持")
    # Return only the established renewal fields, never arbitrary upstream data.
    return 200, {"code": 0, "data": {
        "access_token": data["access_token"],
        "refresh_token": data["refresh_token"],
        "expires_in": expires_in, "token_type": "Bearer",
    }}


def _upstream_message(payload, secrets, fallback):
    """Pass through a short upstream reason unless it could quote a secret."""
    message = payload.get("message") if isinstance(payload, dict) else None
    if not isinstance(message, str):
        return fallback
    message = CONTROL_PATTERN.sub(" ", message).strip()[:MAX_MESSAGE_CHARS]
    if not message or any(secret and secret in message for secret in secrets):
        return fallback
    return message


def _login_post(url, payload, secrets):
    """POST one login JSON body through curl stdin; never retried or logged."""
    curl = shutil.which("curl.exe") or shutil.which("curl")
    if not curl:
        raise LoginError(503, "未找到 curl，请安装 curl 并加入 PATH 后重启服务")
    body = json.dumps(payload, separators=(",", ":"))
    config = "data = " + json.dumps(body) + "\n"
    command = [
        curl, "-q", "--silent", "--show-error", "--config", "-",
        "--proto", "=https", "--connect-timeout", "8", "--max-time", "20",
        "--max-filesize", str(MAX_RESPONSE_BYTES), "--request", "POST",
        "--header", "Accept: application/json",
        "--header", "Content-Type: application/json",
        "--header", "Origin: https://ai.chatflowsai.com",
        "--header", "X-User-UI-Request: 1",
        "--referer", "https://ai.chatflowsai.com/login",
        "--write-out", "\n%{http_code}", url,
    ]
    try:
        result = subprocess.run(
            command, input=config.encode("ascii"), capture_output=True,
            timeout=25, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired as error:
        raise LoginError(504, "登录请求超时，请稍后重试") from error
    except OSError as error:
        raise LoginError(502, "无法启动 curl，请检查本机 curl 是否可用") from error
    if result.returncode:
        status = 504 if result.returncode == 28 else 502
        raise LoginError(status, "登录连接失败，请检查网络后重试")
    raw, separator, status_text = result.stdout.rpartition(b"\n")
    if not separator or not re.fullmatch(rb"[1-5][0-9]{2}", status_text):
        raise LoginError(502, "登录服务返回了无效的 HTTP 响应")
    status = int(status_text)
    if 300 <= status < 400:
        raise LoginError(502, "登录服务要求重定向，请稍后重试")
    if len(raw) > MAX_RESPONSE_BYTES:
        raise LoginError(502, "登录响应超过大小限制")
    try:
        data = json.loads(raw)
    except (ValueError, UnicodeError):
        data = None
    if status in {400, 401, 403}:
        raise LoginError(401, _upstream_message(data, secrets, "邮箱、密码或验证码不正确"))
    if status == 429:
        raise LoginError(429, _upstream_message(data, secrets, "登录过于频繁，请稍后再试"))
    if not 200 <= status < 300:
        raise LoginError(502, _upstream_message(data, secrets, f"登录服务请求失败（HTTP {status}）"))
    if not isinstance(data, dict) or type(data.get("code")) is not int:
        raise LoginError(502, "登录响应格式不正确")
    if data["code"] != 0:
        code = 401 if data["code"] in {400, 401, 403} else 429 if data["code"] == 429 else 502
        raise LoginError(code, _upstream_message(data, secrets, "登录失败，请检查邮箱和密码"))
    if not isinstance(data.get("data"), dict):
        raise LoginError(502, "登录响应缺少数据")
    return data["data"]


def _login_result(data, secrets):
    """Return a 2FA challenge or only the session credential fields."""
    if data.get("requires_2fa") is True:
        temp_token = data.get("temp_token")
        if not isinstance(temp_token, str) or not re.fullmatch(r"[\x21-\x7e]{1,4096}", temp_token):
            raise LoginError(502, "两步验证响应缺少有效的临时凭据")
        masked = data.get("user_email_masked")
        challenge = {"type": "two_factor", "temp_token": temp_token}
        if isinstance(masked, str) and masked:
            challenge["user_email_masked"] = CONTROL_PATTERN.sub("", masked)[:MAX_MESSAGE_CHARS]
        return 428, {"code": 428, "message": "需要两步验证码", "data": {"challenge": challenge}}
    if not _valid_token(data.get("access_token")):
        raise LoginError(502, "登录响应缺少有效的访问 Token")
    token_type = data.get("token_type", "Bearer")
    if not isinstance(token_type, str) or token_type.lower() != "bearer":
        raise LoginError(502, "登录响应的凭据类型不支持")
    result = {"access_token": data["access_token"], "token_type": "Bearer"}
    if _valid_token(data.get("refresh_token")):
        result["refresh_token"] = data["refresh_token"]
    expires_in = data.get("expires_in")
    if type(expires_in) is int and 0 < expires_in <= 315360000:
        result["expires_in"] = expires_in
    return 200, {"code": 0, "data": result}


def request_login(email, password):
    """Exchange email and password for session tokens; the password is never kept."""
    if (not isinstance(email, str) or len(email) > 254 or CONTROL_PATTERN.search(email)
            or not EMAIL_PATTERN.fullmatch(email)):
        raise LoginError(400, "请填写有效的邮箱地址")
    if not isinstance(password, str) or not password or len(password) > 1024:
        raise LoginError(400, "请填写密码")
    secrets = (password,)
    data = _login_post(LOGIN_URL, {"email": email, "password": password}, secrets)
    return _login_result(data, secrets)


def request_login_2fa(temp_token, totp_code):
    """Complete a pending two-factor login exactly once."""
    if not isinstance(temp_token, str) or not re.fullmatch(r"[\x21-\x7e]{1,4096}", temp_token):
        raise LoginError(400, "两步验证已失效，请重新登录")
    if not isinstance(totp_code, str) or not TOTP_PATTERN.fullmatch(totp_code):
        raise LoginError(400, "请填写 6 位两步验证码")
    secrets = (temp_token, totp_code)
    data = _login_post(LOGIN_2FA_URL, {"temp_token": temp_token, "totp_code": totp_code}, secrets)
    return _login_result(data, secrets)

