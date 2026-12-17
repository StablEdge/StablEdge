"""``ScriptedDab``：按脚本回放 DAB 的流式响应，同时记下发出的请求（``WireRecorder`` 的职责）。

模型是真实的 ``BackendProxyChatModel``，只有 ``app.llm.proxy.stream.cloud_client`` 换成挂 ``MockTransport`` 的客户端，
所以请求组装、SSE 解析、chunk 聚合都走生产代码。**不连 DAB。**

脚本按「道」（lane）分组，每道一个回合列表，该道第 N 次请求取第 N 个回合（超出时报错，不静默复用，
免得场景写错还"通过"）。只有一道时直接给列表；多道时给 ``{道名: 列表}`` 和 ``router``（按请求体分道）。
子代理、团队成员、planner / reviewer、压缩摘要都走同一个 ``/llm/chat/stream``，并发时先后不定，所以要按请求体分道；
记录下的 wire 按道名排序、道内保持发出顺序。


- ``DabTurn(events=[...])``：200 + SSE，``events`` 是 DAB 事件 dict（形状见 ``app/llm/proxy/stream.py`` 的解析）；
  ``hold_after`` 给定时，发完前 ``hold_after`` 个事件后挂起，直到 ``release`` 被 set（模拟流中途卡住，用于取消场景）；
- ``DabTurn(status=409, body={...})``：非 200 的错误响应。
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator, AsyncIterator, Callable, Iterator, Mapping
from contextlib import ExitStack, asynccontextmanager, contextmanager
from dataclasses import dataclass, field
from typing import Any, Final
from unittest.mock import patch

import httpx

HTTP_OK: Final = 200
SSE_DATA_PREFIX: Final = "data: "
SSE_LINE_SEP: Final = "\n"
MAIN_LANE: Final = "main"
_ROLE_SYSTEM: Final = "system"
#: 请求体里放 ``purpose``、``tools`` 等附加字段的子对象（``app.llm.proxy.request``）。
_EXTRA_FIELD: Final = "extra"
#: 回放时替换的生产符号（``stream.py`` 以 ``from app.llm.cloud_http import cloud_client`` 引入）。
CLOUD_CLIENT_TARGET: Final = "app.llm.proxy.stream.cloud_client"
#: 测试租约：DAB 地址只用来拼 URL，MockTransport 不发网络请求。
LEASE_BACKEND_URL: Final = "http://dab.parity"
LEASE_AUTH_CONTEXT: Final = "ctx-parity"

#: 按请求体（已解析的 JSON）决定走哪一道。
Router = Callable[[Mapping[str, Any]], str]


def text_delta(text: str) -> dict[str, Any]:
    return {"type": "delta", "delta": text}


def tool_call_delta(index: int, call_id: str, name: str, args: dict[str, Any]) -> dict[str, Any]:
    function = {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}
    return {"type": "delta", "delta": "", "tool_calls": [{"index": index, "id": call_id, "function": function}]}


def thinking(text: str) -> dict[str, Any]:
    return {"type": "thinking", "delta": text}


def usage(prompt_tokens: int, completion_tokens: int) -> dict[str, int]:
    """DAB wire 上的 usage（OpenAI 口径，见 ``context/tokens.normalize_wire_usage``）。"""
    return {"prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens}


def done(*, usage: dict[str, int] | None = None, thinking_blocks: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    event: dict[str, Any] = {"type": "done"}
    if usage is not None:
        event["usage"] = usage
    if thinking_blocks is not None:
        event["thinking_blocks"] = thinking_blocks
    return event


def error_event(code: str, message: str, *, retryable: bool, **extra: Any) -> dict[str, Any]:
    """流内结构化错误（``category`` / ``details`` 等经 *extra* 给）。"""
    return {"type": "error", "error": message, "code": code, "message": message, "retryable": retryable, **extra}


def reply(text: str, *, prompt_tokens: int = 10, completion_tokens: int = 5) -> list[dict[str, Any]]:
    """最常见的一回合：一段正文 + 带 usage 的 done。"""
    return [text_delta(text), done(usage=usage(prompt_tokens, completion_tokens))]


def calls(*specs: tuple[str, str, dict[str, Any]]) -> list[dict[str, Any]]:
    """一回合里发若干个 tool_call（``(id, 工具名, 参数)``，index 按顺序），再发 done。"""
    deltas = [tool_call_delta(index, call_id, name, args) for index, (call_id, name, args) in enumerate(specs)]
    return [*deltas, done(usage=usage(10, 5))]


def system_text(payload: Mapping[str, Any]) -> str:
    """请求体里第一条 system 消息的文本（content 是字符串或文本块列表）。"""
    for message in payload.get("messages") or []:
        if isinstance(message, Mapping) and message.get("role") == _ROLE_SYSTEM:
            content = message.get("content")
            if isinstance(content, str):
                return content
            return "".join(str(block.get("text", "")) for block in content or [] if isinstance(block, Mapping))
    return ""


def route_by_marker(markers: Mapping[str, str], default: str = MAIN_LANE) -> Router:
    """按请求体分道：依次看 *markers* 的每个「标记 → 道名」，标记出现在序列化后的请求体里就归该道。

    标记由场景自己埋（子代理的任务文本、成员名、planner 的提示词片段等），只要能唯一区分即可。
    """

    def route(payload: Mapping[str, Any]) -> str:
        text = json.dumps(payload, ensure_ascii=False)
        return next((lane for marker, lane in markers.items() if marker in text), default)

    return route


def route_by_field(name: str, lanes: Mapping[str, str], default: str = MAIN_LANE) -> Router:
    """按请求体字段的值分道（如顶层 ``model_key`` 区分主模型 / 兜底模型，``extra.purpose`` 区分子代理请求）。

    先看顶层，顶层没有再看 ``extra``（``request._build_extra`` 把 ``purpose`` 等放在那里）。
    """

    def route(payload: Mapping[str, Any]) -> str:
        value = payload.get(name)
        if value is None and isinstance(extra := payload.get(_EXTRA_FIELD), Mapping):
            value = extra.get(name)
        return lanes.get(str(value or ""), default)

    return route


@dataclass
class DabTurn:
    events: list[dict[str, Any]] = field(default_factory=list)
    status: int = HTTP_OK
    body: dict[str, Any] | None = None
    hold_after: int | None = None
    release: asyncio.Event = field(default_factory=asyncio.Event)
    #: 挂起点到达时 set，场景据此触发取消。
    reached_hold: asyncio.Event = field(default_factory=asyncio.Event)
    #: 响应已关闭（读完、客户端读到 done 帧后关连接、或被取消）；取消场景与后台道收尾据此断言连接已释放。
    closed: bool = False


@dataclass(frozen=True)
class WireCall:
    """一次请求：所属道、路径与请求体原始字节（按发出顺序）。"""

    lane: str
    path: str
    body: bytes

    def json(self) -> Any:
        return json.loads(self.body)


def _sse_line(event: dict[str, Any]) -> bytes:
    return f"{SSE_DATA_PREFIX}{json.dumps(event, ensure_ascii=False)}{SSE_LINE_SEP}{SSE_LINE_SEP}".encode()


Script = list[DabTurn] | Mapping[str, list[DabTurn]]


class _TurnBody(httpx.AsyncByteStream):
    """一个回合的响应体：httpx 关闭响应时调 ``aclose``，在这里关掉生成器并记 ``closed``。

    只靠生成器的 ``finally`` 不够：``content=<异步生成器>`` 时 httpx 的 ``aclose`` 是空操作，客户端读到 done 帧就
    break、没读到 EOF 的生成器要等 GC 才关，``closed`` 何时变 True 看 GC 时机（批 1 的 s14 / s27 后台子代理道
    「未收尾」超时即此）；还没开始迭代就被关的生成器，``aclose`` 也进不了 ``finally``。
    """

    def __init__(self, body: AsyncGenerator[bytes, None], turn: DabTurn) -> None:
        self._body = body
        self._turn = turn

    async def __aiter__(self) -> AsyncIterator[bytes]:
        async for part in self._body:
            yield part

    async def aclose(self) -> None:
        try:
            await self._body.aclose()
        finally:
            self._turn.closed = True


class ScriptedDab:
    def __init__(self, script: Script, router: Router | None = None) -> None:
        self.lanes: dict[str, list[DabTurn]] = (
            {MAIN_LANE: list(script)} if isinstance(script, list) else {k: list(v) for k, v in script.items()}
        )
        self._router = router
        self.calls: list[WireCall] = []
        #: 超出脚本的请求。生产代码会把这个 AssertionError 吞成重试 / error 帧，录制与回放吞法一样就成了「零差异」，
        #: 所以另记一份，由 ``parity.record`` 跑完后直接判失败。
        self.overruns: list[str] = []

    def lane_calls(self) -> list[WireCall]:
        """按道名排序、道内保持发出顺序（并发的道之间先后不定，不参与比较）。"""
        return sorted(self.calls, key=lambda call: call.lane)

    def progress(self) -> str:
        """各道进度（超时报错用）：已发请求数 / 脚本回合数，以及挂起未放行、未收尾的回合序号。"""
        parts = []
        for lane, turns in sorted(self.lanes.items()):
            sent = sum(1 for call in self.calls if call.lane == lane)
            held = [i for i, t in enumerate(turns) if t.reached_hold.is_set() and not t.release.is_set()]
            open_ = [i for i, t in enumerate(turns[:sent]) if not t.closed]
            parts.append(f"{lane} 请求 {sent}/{len(turns)} 挂起 {held} 未收尾 {open_}")
        return "；".join(parts)

    def turn(self, lane: str, index: int) -> DabTurn:
        """场景的触发器据此拿到挂起的回合（``reached_hold`` / ``release``）。"""
        return self.lanes[lane][index]

    async def _stream(self, turn: DabTurn) -> AsyncGenerator[bytes, None]:
        try:
            for index, event in enumerate(turn.events):
                if turn.hold_after is not None and index == turn.hold_after:
                    turn.reached_hold.set()
                    await turn.release.wait()
                yield _sse_line(event)
            if turn.hold_after is not None and turn.hold_after >= len(turn.events):
                turn.reached_hold.set()
                await turn.release.wait()
        finally:
            turn.closed = True

    async def handle(self, request: httpx.Request) -> httpx.Response:
        body = bytes(await request.aread())
        lane = self._router(json.loads(body)) if self._router is not None else MAIN_LANE
        turns = self.lanes.get(lane, [])
        number = sum(1 for call in self.calls if call.lane == lane) + 1
        self.calls.append(WireCall(lane=lane, path=request.url.path, body=body))
        if number > len(turns):
            self.overruns.append(f"道 {lane} 第 {number} 次请求超出脚本（共 {len(turns)} 回合）")
            raise AssertionError(f"ScriptedDab：{self.overruns[-1]}")
        turn = turns[number - 1]
        if turn.status != HTTP_OK:
            return httpx.Response(turn.status, json=turn.body or {})
        stream = _TurnBody(self._stream(turn), turn)
        return httpx.Response(HTTP_OK, stream=stream, headers={"content-type": "text/event-stream"})

    def cloud_client(self) -> Callable[..., Any]:
        transport = httpx.MockTransport(self.handle)

        @asynccontextmanager
        async def fake(*, timeout: Any) -> AsyncIterator[httpx.AsyncClient]:
            async with httpx.AsyncClient(transport=transport, timeout=timeout) as client:
                yield client

        return fake

    @contextmanager
    def installed(self) -> Iterator[ScriptedDab]:
        """装上租约与回放客户端；退出时恢复。"""
        from app.credentials.testing import installed_lease

        with ExitStack() as stack:
            lease = installed_lease(agent_backend_url=LEASE_BACKEND_URL, auth_context_id=LEASE_AUTH_CONTEXT)
            stack.enter_context(lease)
            stack.enter_context(patch(CLOUD_CLIENT_TARGET, self.cloud_client()))
            yield self
