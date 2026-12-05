"""Fixed-destination renewal for the provider's documented refresh credential."""

import json
import re
import shutil
import subprocess


REFRESH_URL = "https://ai.chatflowsai.com/api/v1/auth/refresh"
MAX_RESPONSE_BYTES = 1024 * 1024
TOKEN_PATTERN = re.compile(r"[A-Za-z0-9._~-]{1,8192}")


class RefreshError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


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

