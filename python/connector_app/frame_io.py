"""The connector's stdout frame writer and stdio encoding setup.

stdout carries the ``protocol/channel-v1`` frame stream and nothing else; every frame the
process emits is serialised by :func:`emit_frame` here. ``main`` re-exports
:func:`emit_frame` / :func:`emit_status` under their old names and resolves them through
its own module globals (the control loop receives ``emit_status`` from ``main.serve``), so
patching ``main.emit_status`` still intercepts every status the connector reports.
"""

import json
import sys
import time

from connector_app.generated_ack import ChannelDeliveryStatus
from connector_app.generated_frame import ConnectorFrameKind


def force_utf8_stdio() -> None:
    """Pin the frame streams to UTF-8, whatever the OS locale says.

    Python encodes ``stdout`` with the locale encoding by default, which on a Chinese
    Windows install is cp936. The frames are JSON with ``ensure_ascii=False``, so the
    handshake (pure ASCII) works and then the *first message containing non-ASCII text*
    goes out as cp936 bytes. The Host reads UTF-8 lines, so that line fails to decode,
    it takes the read error for a dead pipe and reclaims the process — a live long
    connection that dies the instant someone says 你好.
    """
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="replace")


def emit_frame(kind: str, payload: dict[str, object]) -> None:
    sys.stdout.write(
        json.dumps(
            {"schema_version": 1, "kind": kind, "payload": payload},
            separators=(",", ":"),
            ensure_ascii=False,
        )
        + "\n"
    )
    sys.stdout.flush()


def ack_failed(payload: dict[str, object], error_code: str, *, retryable: bool = False) -> dict[str, object]:
    delivery_id = payload.get("delivery_id")
    return {
        "schema_version": 1,
        "delivery_id": delivery_id if isinstance(delivery_id, str) else "",
        "status": ChannelDeliveryStatus.FAILED,
        "provider_message_id": None,
        "retryable": retryable,
        "error_code": error_code,
        "completed_at": int(time.time() * 1000),
    }


def emit_status(state: str, error_code: str | None = None) -> None:
    payload: dict[str, object] = {"state": state, "protocol_version": "1.0"}
    if error_code is not None:
        payload["error_code"] = error_code
    emit_frame(ConnectorFrameKind.STATUS, payload)


def emit_account_status(provider: str, account_id: str, state: str, error_code: str | None = None) -> None:
    """A status that concerns one account only (today: one Lark inbound worker).

    Same frame as :func:`emit_status`, plus ``provider`` / ``account_id`` so the Host can show
    *which* account lost its inbound instead of one connector-wide "degraded". Hosts that do
    not know these fields read it as an ordinary status frame.
    """
    payload: dict[str, object] = {
        "state": state,
        "protocol_version": "1.0",
        "provider": provider,
        "account_id": account_id,
    }
    if error_code is not None:
        payload["error_code"] = error_code
    emit_frame(ConnectorFrameKind.STATUS, payload)
