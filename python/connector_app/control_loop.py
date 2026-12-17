"""stdin control-frame dispatch: one ``ConnectorControl`` per line, routed to the connector.

Kept apart from the account lifecycle in ``main`` so the wire handling (schema check,
action routing, readiness ordering) reads in one place. The connector and the status
writer are passed in; ``main.serve`` supplies both.
"""

from __future__ import annotations

import asyncio
import json
import sys
from collections.abc import Callable
from typing import TYPE_CHECKING

from connector_app.generated_control import ConnectorControlAction

if TYPE_CHECKING:
    from connector_app.main import Connector

CONTROL_INVALID = "CHANNEL_CONTROL_INVALID"
CONTROL_UNSUPPORTED = "CHANNEL_CONTROL_UNSUPPORTED"


EmitStatus = Callable[..., None]


async def dispatch(connector: Connector, emit_status: EmitStatus) -> int:
    pending: list[asyncio.Task[None]] = []
    while True:
        raw_line = await asyncio.to_thread(sys.stdin.readline)
        if raw_line == "":
            # stdin 关闭意味着 Host 走了（或它的写端被回收）。不留痕的话，这条正常的
            # 退出路径与"Python 崩了"在宿主侧长得一模一样：两者都只是进程消失。
            print("control stdin closed; connector exiting", file=sys.stderr, flush=True)
            break
        try:
            command = json.loads(raw_line)
        except json.JSONDecodeError:
            emit_status("failed", CONTROL_INVALID)
            continue
        if not isinstance(command, dict) or command.get("schema_version") != 1:
            emit_status("failed", CONTROL_INVALID)
            continue
        action = command.get("action")
        payload = command.get("payload")
        payload = payload if isinstance(payload, dict) else {}
        if action == ConnectorControlAction.START:
            # Readiness 表示“控制进程已接管 stdin/stdout”，不是“每个外部 provider
            # 已联网”。必须先发 healthy 再启动 provider：Lark SDK 缺失时它的线程能在
            # 几毫秒内回报 degraded，若抢在 healthy 前面，Host 会把真实错误吞成泛化的
            # CHANNEL_CONNECTOR_START_FAILED，用户反而不知道该补 SDK 还是检查应用权限。
            emit_status("healthy")
            connector.start(payload)
        elif action == ConnectorControlAction.HEALTH:
            emit_status("healthy" if connector.started else "stopped")
        elif action == ConnectorControlAction.ATTACH:
            # Bytes only; the `deliver` that names this attachment arrives right after. Handled
            # inline (no task) so ordering with that deliver is guaranteed by stdin order.
            connector.attach(payload)
        elif action == ConnectorControlAction.DELIVER:
            # Delivery hits the network; running it inline would stall stdin and stall
            # every later frame behind one slow provider call.
            pending.append(asyncio.create_task(connector.deliver(payload)))
            pending = [task for task in pending if not task.done()]
        elif action == ConnectorControlAction.BACKFILL:
            # 补拉会翻好几页，同样不能堵住 stdin；结果帧由 connector 在拉完后自己发。
            pending.append(asyncio.create_task(connector.backfill(payload)))
            pending = [task for task in pending if not task.done()]
        elif action == ConnectorControlAction.STOP:
            await connector.stop()
            emit_status("stopped")
            return 0
        else:
            emit_status("failed", CONTROL_UNSUPPORTED)
    await connector.stop()
    return 0
