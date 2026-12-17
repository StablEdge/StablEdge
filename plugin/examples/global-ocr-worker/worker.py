"""Minimal global OCR service example.

This intentionally bundles no OCR model. It returns text_hint unchanged so the
service protocol and packaging flow stay small and reproducible.
"""

import json
import sys


def reply(request_id, result=None, error=None):
    message = {"jsonrpc": "2.0", "id": request_id}
    if error is None:
        message["result"] = result
    else:
        message["error"] = error
    print(json.dumps(message, ensure_ascii=False), flush=True)


for raw_line in sys.stdin:
    try:
        request = json.loads(raw_line)
        method = request.get("method")
        if method == "worker.initialize":
            params = request.get("params", {})
            reply(
                request["id"],
                {
                    "plugin_id": params.get("plugin_id"),
                    "worker_id": params.get("worker_id"),
                    "protocol_version": "2.0",
                    "methods": ["ocr.recognize"],
                    "features": ["cancel"],
                    "runtime_version": sys.version.split()[0],
                },
            )
        elif method == "worker.health":
            reply(request["id"], {"status": "degraded", "detail": "No OCR model bundled"})
        elif method == "worker.invoke":
            invoke_params = request.get("params", {})
            if invoke_params.get("operation") != "ocr.recognize":
                reply(request["id"], error={"code": -32601, "message": "Unknown operation"})
                continue
            value = invoke_params.get("input", {})
            reply(
                request["id"],
                {
                    "output": {
                        "text": str(value.get("text_hint", "")),
                        "confidence": 0,
                        "fallback": True,
                        "notice": "No OCR model bundled; text_hint was returned unchanged.",
                    }
                },
            )
        elif method == "worker.shutdown":
            reply(request["id"], {"accepted": True})
            break
        else:
            reply(request.get("id"), error={"code": -32601, "message": "Method not found"})
    except Exception as error:  # Protocol errors belong on stderr.
        print(str(error), file=sys.stderr, flush=True)
