"""Minimal Streamable HTTP MCP server for the host remote smoke test
(`src-tauri/src/mcp/smoke_http_tests.rs`).

Standard library only. Binds 127.0.0.1 on an ephemeral port and prints `PORT <n>` as the first
stdout line; diagnostics go to stderr. One endpoint, `POST /mcp`:

- server/discover: rejected so the client falls back to initialize. `--discover jsonrpc` answers
  HTTP 200 with a JSON-RPC "method not found"; `--discover http400` answers a plain-text 400
  (what middleware in front of an older server does);
- initialize: opens a session (`Mcp-Session-Id`); every later request must carry it, an unknown
  id gets 404 (session expired), a missing one 400;
- tools/list, tools/call, ping; notifications get 202; notifications/cancelled stops `slow`.
`GET /mcp` answers 405 (no standalone stream); `DELETE /mcp` ends the session.

Tools:
- echo            returns its arguments as JSON;
- slow            answers over SSE, sends notifications/progress when a progressToken is given,
                  stops on cancel;
- expire_session  replies, then forgets the caller's session so the next request gets 404.

Options:
  --log PATH        append every received message as a JSON line: method, id, whether a session
                    was attached, the request *header names* and an auth verdict. Header values are
                    never written, so the test can assert the token does not leak anywhere;
  --require-token T every request needs `Authorization: Bearer T`, otherwise 401 with
                    `WWW-Authenticate: Bearer`;
  --discover MODE   `jsonrpc` (default) or `http400`;
  --legacy-sse      speak the deprecated HTTP+SSE transport (protocol 2024-11-05) instead:
                    `GET /sse` opens the event stream and first sends an `endpoint` event
                    (`/messages?session=<id>`), then keep-alive comments and `message` events whose
                    JSON is split over several `data:` lines; `POST /messages?session=<id>` answers
                    202 and the JSON-RPC reply arrives on the stream. A Streamable HTTP `POST /sse`
                    gets 405, so an `http` client falls back. Only `echo` is callable here;
  --endpoint-cross-origin  with `--legacy-sse`, announce the endpoint as an absolute URL on
                    `localhost` (a different origin from `127.0.0.1`), which the client must refuse;
  --tls-cert PATH --tls-key PATH --client-ca PATH  serve HTTPS and require a client certificate
                    issued by the given CA (mutual TLS). Handshakes without one fail before any
                    HTTP request is read, and are logged as `tls_handshake_failed`.
"""

import argparse
import json
import queue
import sys
import threading
import time
import urllib.parse
import uuid
import ssl
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"
ENDPOINT = "/mcp"
SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
FALLBACK_VERSION = SUPPORTED_VERSIONS[0]
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
DISCOVER_JSONRPC = "jsonrpc"
DISCOVER_HTTP400 = "http400"
SESSION_HEADER = "Mcp-Session-Id"
AUTH_HEADER = "Authorization"
BEARER_PREFIX = "Bearer "
JSON_TYPE = "application/json"
SSE_TYPE = "text/event-stream"
TEXT_TYPE = "text/plain"
SLOW_DEFAULT_SECONDS = 30.0
SLOW_TICK_SECONDS = 0.2
PROGRESS_EVERY_TICKS = 5
SERVER_NAME = "se-http-smoke"
SERVER_VERSION = "1.0.0"
HANDSHAKE_METHODS = ("server/discover", "initialize")
LEGACY_SSE_PATH = "/sse"
LEGACY_MESSAGES_PATH = "/messages"
LEGACY_SESSION_PARAM = "session"
CROSS_ORIGIN_HOST = "localhost"
KEEPALIVE_SECONDS = 0.5
JSON_INDENT = 1

_log_lock = threading.Lock()
_state_lock = threading.Lock()
_sessions = set()
_inflight = {}
_streams = {}
_options = None


def log_err(message):
    sys.stderr.write(f"[http-smoke] {message}\n")
    sys.stderr.flush()


def record(entry):
    if not _options.log:
        return
    entry = dict(entry, at=time.time())
    with _log_lock, open(_options.log, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(entry, ensure_ascii=False) + "\n")


def tool_list():
    return [
        {
            "name": "echo",
            "description": "Echo the text back unchanged.",
            "inputSchema": {"type": "object", "properties": {"text": {"type": "string"}}},
            "annotations": {"readOnlyHint": True},
        },
        {
            "name": "slow",
            "description": "Stream progress for a while; stops when cancelled.",
            "inputSchema": {"type": "object", "properties": {"seconds": {"type": "number"}}},
            "annotations": {"readOnlyHint": True},
        },
        {
            "name": "expire_session",
            "description": "Forget the caller's session after replying.",
            "inputSchema": {"type": "object", "properties": {}},
        },
    ]


def text_result(text, structured):
    return {"content": [{"type": "text", "text": text}], "structuredContent": structured, "isError": False}


def result_message(request_id, result):
    return {"jsonrpc": "2.0", "id": request_id, "result": result}


def error_message(request_id, code, message):
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def initialize_result(message):
    requested = (message.get("params") or {}).get("protocolVersion")
    version = requested if requested in SUPPORTED_VERSIONS else FALLBACK_VERSION
    return {
        "protocolVersion": version,
        "capabilities": {"tools": {"listChanged": True}},
        "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
    }


def legacy_reply(message):
    """JSON-RPC reply pushed onto the legacy event stream; None for notifications."""
    request_id = message.get("id")
    method = message.get("method")
    params = message.get("params") or {}
    if request_id is None:
        return None
    if method == "initialize":
        return result_message(request_id, initialize_result(message))
    if method == "tools/list":
        return result_message(request_id, {"tools": tool_list()})
    if method == "ping":
        return result_message(request_id, {})
    if method == "tools/call" and params.get("name") == "echo":
        arguments = params.get("arguments") or {}
        text = str(arguments.get("text", ""))
        return result_message(request_id, text_result(text, {"echo": arguments}))
    return error_message(request_id, METHOD_NOT_FOUND, f"not available over HTTP+SSE: {method}")


def sse_message_frame(message):
    lines = json.dumps(message, ensure_ascii=False, indent=JSON_INDENT).splitlines()
    return ("event: message\n" + "".join(f"data: {line}\n" for line in lines) + "\n").encode()


class Handler(BaseHTTPRequestHandler):
    server_version = "se-http-smoke"

    def log_message(self, format, *args):  # noqa: A002 - BaseHTTPRequestHandler signature
        log_err(format % args)

    # ---- response helpers ----
    def respond(self, status, body=b"", content_type=TEXT_TYPE, headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        if body:
            self.wfile.write(body)

    def respond_json(self, message, headers=None):
        body = json.dumps(message, ensure_ascii=False).encode("utf-8")
        self.respond(200, body, JSON_TYPE, headers)

    def sse_event(self, message):
        data = json.dumps(message, ensure_ascii=False)
        self.wfile.write(f"event: message\ndata: {data}\n\n".encode())
        self.wfile.flush()

    # ---- checks ----
    def auth_verdict(self):
        value = self.headers.get(AUTH_HEADER)
        if not _options.require_token:
            return "not_required"
        if value is None:
            return "missing"
        return "ok" if value == BEARER_PREFIX + _options.require_token else "bad"

    def header_names(self):
        return sorted({name.lower() for name in self.headers.keys()})

    # ---- verbs ----
    def do_GET(self):  # noqa: N802 - http.server naming
        if _options.legacy_sse and self.path.split("?", 1)[0] == LEGACY_SSE_PATH:
            self.open_legacy_stream()
            return
        self.respond(405)

    # ---- legacy HTTP+SSE ----
    def legacy_endpoint(self, session):
        relative = f"{LEGACY_MESSAGES_PATH}?{LEGACY_SESSION_PARAM}={session}"
        if not _options.endpoint_cross_origin:
            return relative
        return f"http://{CROSS_ORIGIN_HOST}:{self.server.server_address[1]}{relative}"

    def open_legacy_stream(self):
        verdict = self.auth_verdict()
        record({"event": "sse_opened", "headers": self.header_names(), "auth": verdict})
        if verdict in ("missing", "bad"):
            self.respond(401, b"unauthorized", headers={"WWW-Authenticate": 'Bearer realm="smoke"'})
            return
        session = uuid.uuid4().hex
        outbox = queue.Queue()
        with _state_lock:
            _streams[session] = outbox
        self.send_response(200)
        self.send_header("Content-Type", SSE_TYPE)
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        try:
            self.wfile.write(f": legacy stream\nevent: endpoint\ndata: {self.legacy_endpoint(session)}\n\n".encode())
            self.wfile.flush()
            while True:
                try:
                    message = outbox.get(timeout=KEEPALIVE_SECONDS)
                except queue.Empty:
                    self.wfile.write(b": keep-alive\n\n")
                    self.wfile.flush()
                    continue
                self.wfile.write(sse_message_frame(message))
                self.wfile.flush()
        except OSError:
            record({"event": "sse_closed"})
        finally:
            with _state_lock:
                _streams.pop(session, None)
            self.close_connection = True

    def legacy_post(self):
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        session = (query.get(LEGACY_SESSION_PARAM) or [None])[0]
        length = int(self.headers.get("Content-Length") or 0)
        try:
            message = json.loads(self.rfile.read(length) or b"null")
        except ValueError:
            self.respond(400, b"bad json")
            return
        if not isinstance(message, dict):
            self.respond(400, b"expected one JSON-RPC message")
            return
        verdict = self.auth_verdict()
        record({
            "method": message.get("method"),
            "id": message.get("id"),
            "params": message.get("params"),
            "session": session is not None,
            "headers": self.header_names(),
            "auth": verdict,
            "transport": "sse",
        })
        if verdict in ("missing", "bad"):
            self.respond(401, b"unauthorized")
            return
        with _state_lock:
            outbox = _streams.get(session)
        if outbox is None:
            self.respond(404, b"unknown session")
            return
        reply = legacy_reply(message)
        if reply is not None:
            outbox.put(reply)
        self.respond(202, b"Accepted")

    def do_DELETE(self):  # noqa: N802
        session = self.headers.get(SESSION_HEADER)
        with _state_lock:
            _sessions.discard(session)
        record({"event": "session_deleted"})
        self.respond(200)

    def do_POST(self):  # noqa: N802
        if _options.legacy_sse:
            if self.path.split("?", 1)[0] == LEGACY_MESSAGES_PATH:
                self.legacy_post()
                return
            record({"event": "streamable_post_rejected"})
            self.respond(405)
            return
        if self.path.split("?", 1)[0] != ENDPOINT:
            self.respond(404)
            return
        length = int(self.headers.get("Content-Length") or 0)
        try:
            message = json.loads(self.rfile.read(length) or b"null")
        except ValueError:
            self.respond(400, b"bad json")
            return
        if not isinstance(message, dict):
            self.respond(400, b"expected one JSON-RPC message")
            return
        verdict = self.auth_verdict()
        session = self.headers.get(SESSION_HEADER)
        method = message.get("method")
        record({
            "method": method,
            "id": message.get("id"),
            "params": message.get("params"),
            "session": session is not None,
            "headers": self.header_names(),
            "auth": verdict,
        })
        if verdict in ("missing", "bad"):
            self.respond(401, b"unauthorized", headers={"WWW-Authenticate": 'Bearer realm="smoke"'})
            return
        if method in HANDSHAKE_METHODS:
            self.handshake(message)
            return
        with _state_lock:
            known = session in _sessions
        if session is None:
            self.respond(400, b"missing session")
            return
        if not known:
            record({"event": "session_expired_404"})
            self.respond(404, b"session expired")
            return
        self.dispatch(message, session)

    def handshake(self, message):
        request_id = message.get("id")
        if message.get("method") == "server/discover":
            if _options.discover == DISCOVER_HTTP400:
                self.respond(400, b"unknown method")
            else:
                self.respond_json(error_message(request_id, METHOD_NOT_FOUND, "method not found"))
            return
        session = uuid.uuid4().hex
        with _state_lock:
            _sessions.add(session)
        record({"event": "session_opened"})
        self.respond_json(
            result_message(request_id, initialize_result(message)),
            headers={SESSION_HEADER: session},
        )

    def dispatch(self, message, session):
        method = message.get("method")
        request_id = message.get("id")
        params = message.get("params") or {}
        if request_id is None:
            if method == "notifications/cancelled":
                key = json.dumps(params.get("requestId"))
                with _state_lock:
                    cancel = _inflight.pop(key, None)
                if cancel is not None:
                    cancel.set()
            self.respond(202)
        elif method == "tools/list":
            self.respond_json(result_message(request_id, {"tools": tool_list()}))
        elif method == "ping":
            self.respond_json(result_message(request_id, {}))
        elif method == "tools/call":
            self.call_tool(request_id, params, session)
        else:
            self.respond_json(error_message(request_id, METHOD_NOT_FOUND, f"method not found: {method}"))

    def call_tool(self, request_id, params, session):
        name = params.get("name")
        arguments = params.get("arguments") or {}
        if name == "echo":
            text = str(arguments.get("text", ""))
            self.respond_json(result_message(request_id, text_result(text, {"echo": arguments})))
        elif name == "expire_session":
            self.respond_json(result_message(request_id, text_result("expired", {"expired": True})))
            with _state_lock:
                _sessions.discard(session)
            record({"event": "session_forgotten"})
        elif name == "slow":
            self.run_slow(request_id, arguments, (params.get("_meta") or {}).get("progressToken"))
        else:
            self.respond_json(error_message(request_id, INVALID_PARAMS, f"unknown tool {name}"))

    def run_slow(self, request_id, arguments, token):
        seconds = float(arguments.get("seconds", SLOW_DEFAULT_SECONDS))
        ticks = max(1, int(seconds / SLOW_TICK_SECONDS))
        cancel = threading.Event()
        with _state_lock:
            _inflight[json.dumps(request_id)] = cancel
        self.send_response(200)
        self.send_header("Content-Type", SSE_TYPE)
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        record({"event": "slow_started", "id": request_id, "progress_token": token})
        try:
            for tick in range(ticks):
                if cancel.wait(SLOW_TICK_SECONDS):
                    record({"event": "slow_cancelled", "id": request_id})
                    return
                if token is not None and tick % PROGRESS_EVERY_TICKS == 0:
                    self.sse_event({
                        "jsonrpc": "2.0",
                        "method": "notifications/progress",
                        "params": {"progressToken": token, "progress": tick, "total": ticks},
                    })
            record({"event": "slow_finished", "id": request_id})
            self.sse_event(result_message(request_id, text_result(f"slept {seconds}s", {"slept": seconds})))
        except OSError:
            record({"event": "slow_stream_closed", "id": request_id})
        finally:
            with _state_lock:
                _inflight.pop(json.dumps(request_id), None)
            self.close_connection = True


class MutualTlsServer(ThreadingHTTPServer):
    """HTTPS that demands a client certificate signed by `--client-ca`.

    The handshake runs per connection in the handler thread, so a client that never presents a
    certificate cannot stall the accept loop."""

    def server_bind(self):
        super().server_bind()
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(_options.tls_cert, _options.tls_key)
        context.load_verify_locations(_options.client_ca)
        context.verify_mode = ssl.CERT_REQUIRED
        self._tls = context

    def finish_request(self, request, client_address):
        try:
            request = self._tls.wrap_socket(request, server_side=True)
        except (ssl.SSLError, OSError) as error:
            record({"event": "tls_handshake_failed", "reason": type(error).__name__})
            return
        peer = request.getpeercert() or {}
        record({"event": "tls_client_cert", "subject": [list(rdn[0]) for rdn in peer.get("subject", ())]})
        super().finish_request(request, client_address)


def main():
    global _options
    parser = argparse.ArgumentParser()
    parser.add_argument("--log")
    parser.add_argument("--require-token")
    parser.add_argument("--discover", choices=[DISCOVER_JSONRPC, DISCOVER_HTTP400], default=DISCOVER_JSONRPC)
    parser.add_argument("--legacy-sse", action="store_true")
    parser.add_argument("--endpoint-cross-origin", action="store_true")
    parser.add_argument("--tls-cert")
    parser.add_argument("--tls-key")
    parser.add_argument("--client-ca")
    _options = parser.parse_args()
    server = MutualTlsServer((HOST, 0), Handler) if _options.tls_cert else ThreadingHTTPServer((HOST, 0), Handler)
    server.daemon_threads = True
    port = server.server_address[1]
    sys.stdout.write(f"PORT {port}\n")
    sys.stdout.flush()
    log_err(f"listening on {HOST}:{port} discover={_options.discover} legacy_sse={_options.legacy_sse}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
