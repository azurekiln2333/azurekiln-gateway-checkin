"""Local ChatflowsAI check-in UI and a fixed-destination API proxy."""

import argparse
import json
import re
import shutil
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


UPSTREAM = "https://ai.chatflowsai.com"
PUBLIC = Path(__file__).resolve().parent / "public"
MAX_RESPONSE_BYTES = 1024 * 1024
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:161.0) "
    "Gecko/20100101 Firefox/161.0"
)
STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/styles.css": ("styles.css", "text/css; charset=utf-8"),
}
API_METHODS = {"/api/checkin/status": "GET", "/api/checkin": "POST"}


class UpstreamError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def request_upstream(method, path, token):
    """Use curl's TLS stack; credentials go through stdin, never argv or a file."""
    if API_METHODS.get(path) != method:
        raise UpstreamError(400, "不支持的上游请求")
    if not re.fullmatch(r"[A-Za-z0-9._~-]{1,8192}", token):
        raise UpstreamError(400, "Token 格式不正确")
    curl = shutil.which("curl.exe") or shutil.which("curl")
    if not curl:
        raise UpstreamError(503, "未找到 curl，请安装 curl 并加入 PATH 后重启服务")
    command = [
        curl, "-q", "--silent", "--show-error", "--config", "-",
        "--proto", "=https", "--connect-timeout", "8", "--max-time", "20",
        "--max-filesize", str(MAX_RESPONSE_BYTES),
        "--request", method,
        "--header", "Accept: application/json",
        "--header", "Content-Type: application/json",
        "--header", "X-User-UI-Request: 1",
        "--user-agent", USER_AGENT,
        "--referer", UPSTREAM + "/checkin/",
        "--write-out", "\n%{http_code}", UPSTREAM + path,
    ]
    config = f'header = "Authorization: Bearer {token}"\n'.encode("ascii")
    try:
        result = subprocess.run(
            command, input=config, capture_output=True, timeout=25,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except subprocess.TimeoutExpired as error:
        raise UpstreamError(504, "上游请求超时，请查询签到状态后再操作") from error
    except OSError as error:
        raise UpstreamError(502, "无法启动 curl，请检查本机 curl 是否可用") from error
    if result.returncode:
        if result.returncode == 28:
            raise UpstreamError(504, "上游请求超时，请查询签到状态后再操作")
        raise UpstreamError(502, f"连接上游失败（curl 错误码 {result.returncode}），请检查网络")
    body, separator, status_text = result.stdout.rpartition(b"\n")
    if not separator or not re.fullmatch(rb"[1-5][0-9]{2}", status_text):
        raise UpstreamError(502, "上游返回了无效的 HTTP 响应")
    status = int(status_text)
    if 300 <= status < 400:
        raise UpstreamError(502, "上游要求重定向，请重新登录官网后获取 Token")
    if len(body) > MAX_RESPONSE_BYTES:
        raise UpstreamError(502, "上游响应超过大小限制")
    try:
        data = json.loads(body)
    except (ValueError, UnicodeError) as error:
        raise UpstreamError(502, f"上游返回非 JSON 响应（HTTP {status}）") from error
    if not isinstance(data, dict) or not isinstance(data.get("code"), int):
        raise UpstreamError(502, f"上游响应格式不正确（HTTP {status}）")
    return status, data


class CheckinServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address, transport=request_upstream):
        super().__init__(address, Handler)
        self.transport = transport
        port = self.server_port
        self.allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}


class Handler(BaseHTTPRequestHandler):
    server_version = "CheckinLocal/1.0"
    sys_version = ""

    def log_message(self, *_args):
        # Request URLs and headers are not written to logs.
        pass

    def send_content(self, status, body, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; connect-src 'self'; script-src 'self'; "
            "style-src 'self'; img-src 'self'; base-uri 'none'; "
            "frame-ancestors 'none'; form-action 'self'",
        )
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, status, data):
        self.send_content(
            status, json.dumps(data, ensure_ascii=False).encode("utf-8"),
            "application/json; charset=utf-8",
        )

    def fail(self, status, message):
        self.send_json(status, {"code": status, "message": message})

    def dispatch(self):
        host = self.headers.get("Host", "").lower()
        if host not in self.server.allowed_hosts:
            return self.fail(403, "请通过本机地址访问")
        origin = self.headers.get("Origin")
        if origin and origin not in {f"http://{item}" for item in self.server.allowed_hosts}:
            return self.fail(403, "仅接受本地页面发起的请求")
        target = urlsplit(self.path)
        if target.scheme or target.netloc or target.query or target.fragment:
            return self.fail(400, "请使用页面操作；Token 通过 Authorization 请求头传递")
        path = target.path
        if path in STATIC_FILES:
            if self.command not in {"GET", "HEAD"}:
                return self.fail(405, "请求方法不支持")
            filename, content_type = STATIC_FILES[path]
            try:
                body = (PUBLIC / filename).read_bytes()
            except OSError:
                return self.fail(500, "页面文件缺失，请保留完整项目目录")
            return self.send_content(200, body, content_type)
        if path not in API_METHODS:
            return self.fail(404, "接口不存在")
        if self.command != API_METHODS[path]:
            return self.fail(405, "请求方法不支持")
        if self.headers.get("Transfer-Encoding") or self.headers.get("Content-Length", "0") != "0":
            return self.fail(400, "该接口无需请求体")
        auth = self.headers.get("Authorization", "")
        match = re.fullmatch(r"Bearer ([A-Za-z0-9._~-]{1,8192})", auth, re.IGNORECASE)
        if not match:
            return self.fail(401, "请填写有效的 Bearer Token")
        try:
            status, data = self.server.transport(self.command, path, match.group(1))
        except UpstreamError as error:
            return self.fail(error.status, str(error))
        return self.send_json(status, data)

    do_GET = dispatch
    do_HEAD = dispatch
    do_POST = dispatch
    do_PUT = dispatch
    do_PATCH = dispatch
    do_DELETE = dispatch
    do_OPTIONS = dispatch


def main():
    parser = argparse.ArgumentParser(description="Local ChatflowsAI check-in")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("port must be between 1 and 65535")
    try:
        server = CheckinServer(("127.0.0.1", args.port))
    except OSError as error:
        parser.exit(1, f"Cannot listen on port {args.port}: {error}\n")
    print(f"Open http://127.0.0.1:{args.port}  |  Ctrl+C to stop", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
