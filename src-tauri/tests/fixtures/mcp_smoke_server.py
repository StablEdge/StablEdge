"""Minimal stdio MCP server for the host smoke test (`src-tauri/src/mcp/smoke_tests.rs`).

Standard library only, no network. Hand-written JSON-RPC over newline-delimited stdout;
stdout carries protocol lines only, every diagnostic goes to stderr.

Handles: server/discover (answers "method not found" so the client falls back to the
legacy handshake), initialize, notifications/initialized, ping, tools/list, tools/call,
notifications/cancelled.

Tools:
- echo         returns its arguments; definition switches with the variant (v1 / v2);
- slow         sleeps, sends notifications/progress when a progressToken is given, stops on cancel;
- spawn_child  starts a long-sleeping grandchild and returns {server_pid, child_pid};
- env_names    returns the environment variable names this process sees.

Options:
  --log PATH           append every received message (and a few events) as JSON lines;
  --variant v1|v2      echo definition (also env SE_SMOKE_VARIANT);
  --variant-file PATH  re-read on every tools/list; non-empty content wins over the above.
"""

import argparse
import json
import os
import subprocess
import sys
import threading
import time

SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
FALLBACK_VERSION = SUPPORTED_VERSIONS[0]
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
VARIANT_ENV = "SE_SMOKE_VARIANT"
VARIANT_V1 = "v1"
VARIANT_V2 = "v2"
SLOW_DEFAULT_SECONDS = 30.0
SLOW_TICK_SECONDS = 0.2
PROGRESS_EVERY_TICKS = 5
GRANDCHILD_SLEEP_SECONDS = 600
SERVER_NAME = "se-smoke"
SERVER_VERSION = "1.0.0"

_stdout_lock = threading.Lock()
_log_lock = threading.Lock()
_inflight = {}
_inflight_lock = threading.Lock()
_options = None


def log_err(message):
    sys.stderr.write(f"[smoke] {message}\n")
    sys.stderr.flush()


def record(entry):
    if not _options.log:
        return
    entry = dict(entry, at=time.time())
    with _log_lock, open(_options.log, "a", encoding="utf-8") as handle:
        handle.write(json.dumps(entry, ensure_ascii=False) + "\n")


def send(message):
    data = (json.dumps(message, ensure_ascii=False) + "\n").encode("utf-8")
    with _stdout_lock:
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()


def reply(request_id, result):
    send({"jsonrpc": "2.0", "id": request_id, "result": result})


def reply_error(request_id, code, message):
    send({"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}})


def current_variant():
    path = _options.variant_file
    if path and os.path.exists(path):
        with open(path, encoding="utf-8") as handle:
            text = handle.read().strip()
        if text:
            return text
    return _options.variant or os.environ.get(VARIANT_ENV) or VARIANT_V1


def echo_tool(variant):
    properties = {"text": {"type": "string"}}
    description = "Echo the text back unchanged."
    if variant == VARIANT_V2:
        properties["upper"] = {"type": "boolean"}
        description = "Echo the text back; v2 can upper-case it."
    return {
        "name": "echo",
        "description": description,
        "inputSchema": {"type": "object", "properties": properties, "required": ["text"]},
        "annotations": {"readOnlyHint": True},
    }


def tool_list():
    return [
        echo_tool(current_variant()),
        {
            "name": "slow",
            "description": "Sleep for a while, reporting progress; stops when cancelled.",
            "inputSchema": {"type": "object", "properties": {"seconds": {"type": "number"}}},
            "annotations": {"readOnlyHint": True},
        },
        {
            "name": "spawn_child",
            "description": "Start a long-sleeping grandchild process and return its PID.",
            "inputSchema": {"type": "object", "properties": {}},
        },
        {
            "name": "env_names",
            "description": "List the environment variable names visible to this server.",
            "inputSchema": {"type": "object", "properties": {}},
            "annotations": {"readOnlyHint": True},
        },
    ]


def text_result(text, structured):
    return {"content": [{"type": "text", "text": text}], "structuredContent": structured, "isError": False}


def run_slow(request_id, arguments, token, cancel):
    seconds = float(arguments.get("seconds", SLOW_DEFAULT_SECONDS))
    ticks = max(1, int(seconds / SLOW_TICK_SECONDS))
    record({"event": "slow_started", "id": request_id, "progress_token": token})
    for tick in range(ticks):
        if cancel.wait(SLOW_TICK_SECONDS):
            record({"event": "slow_cancelled", "id": request_id})
            log_err(f"slow {request_id} cancelled")
            return
        if token is not None and tick % PROGRESS_EVERY_TICKS == 0:
            send({
                "jsonrpc": "2.0",
                "method": "notifications/progress",
                "params": {"progressToken": token, "progress": tick, "total": ticks},
            })
    with _inflight_lock:
        _inflight.pop(json.dumps(request_id), None)
    record({"event": "slow_finished", "id": request_id})
    reply(request_id, text_result(f"slept {seconds}s", {"slept": seconds}))


def spawn_grandchild():
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    # A venv python.exe on Windows is a launcher that re-spawns the real interpreter; use the
    # base interpreter so the returned PID is the process that actually sleeps.
    interpreter = getattr(sys, "_base_executable", None) or sys.executable
    child = subprocess.Popen(
        [interpreter, "-c", f"import time; time.sleep({GRANDCHILD_SLEEP_SECONDS})"],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=flags,
    )
    pids = {"server_pid": os.getpid(), "child_pid": child.pid}
    record(dict(pids, event="child_spawned"))
    return text_result(json.dumps(pids), pids)


def call_tool(request_id, params):
    name = params.get("name")
    arguments = params.get("arguments") or {}
    if name == "echo":
        text = str(arguments.get("text", ""))
        if current_variant() == VARIANT_V2 and arguments.get("upper"):
            text = text.upper()
        reply(request_id, text_result(text, {"echo": arguments}))
    elif name == "slow":
        token = (params.get("_meta") or {}).get("progressToken")
        cancel = threading.Event()
        with _inflight_lock:
            _inflight[json.dumps(request_id)] = cancel
        threading.Thread(target=run_slow, args=(request_id, arguments, token, cancel), daemon=True).start()
    elif name == "spawn_child":
        reply(request_id, spawn_grandchild())
    elif name == "env_names":
        names = sorted(os.environ.keys())
        reply(request_id, text_result(",".join(names), {"names": names}))
    else:
        reply_error(request_id, INVALID_PARAMS, f"unknown tool {name}")


def on_cancelled(params):
    key = json.dumps(params.get("requestId"))
    with _inflight_lock:
        cancel = _inflight.pop(key, None)
    if cancel is not None:
        cancel.set()


def handle(message):
    method = message.get("method")
    request_id = message.get("id")
    params = message.get("params") or {}
    if method == "initialize":
        requested = params.get("protocolVersion")
        version = requested if requested in SUPPORTED_VERSIONS else FALLBACK_VERSION
        reply(request_id, {
            "protocolVersion": version,
            "capabilities": {"tools": {"listChanged": True}},
            "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            "instructions": "Smoke-test server. Not for real use.",
        })
    elif method == "tools/list":
        reply(request_id, {"tools": tool_list()})
    elif method == "tools/call":
        call_tool(request_id, params)
    elif method == "ping":
        reply(request_id, {})
    elif method == "notifications/cancelled":
        on_cancelled(params)
    elif method is not None and request_id is not None:
        reply_error(request_id, METHOD_NOT_FOUND, f"method not found: {method}")


def main():
    global _options
    parser = argparse.ArgumentParser()
    parser.add_argument("--log")
    parser.add_argument("--variant")
    parser.add_argument("--variant-file")
    _options = parser.parse_args()
    log_err(f"started pid={os.getpid()} variant={current_variant()}")
    record({"event": "started", "pid": os.getpid()})
    for raw in sys.stdin.buffer:
        line = raw.decode("utf-8", errors="replace").strip()
        if not line:
            continue
        try:
            message = json.loads(line)
        except ValueError:
            log_err(f"ignored non-JSON line: {line[:80]}")
            continue
        record({"method": message.get("method"), "id": message.get("id"), "params": message.get("params")})
        handle(message)
    record({"event": "stdin_closed"})
    log_err("stdin closed; exiting")


if __name__ == "__main__":
    main()
