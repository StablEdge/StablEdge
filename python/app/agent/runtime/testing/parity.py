"""自研引擎对黄金文件的现场比对（对齐稿 §7.2；W8 起只有自研引擎）。

``assert_parity(scenario)``：

1. 黄金文件 ``testdata/parity/<场景>.json`` 是批 1 用 langgraph 录的（审后入库）；没有就直接判失败，
   不 skip（零差异门槛不允许静默漏比）；
2. 自研引擎跑一遍，比 ``GOLDEN_SECTIONS``（wire 请求体、SSE 帧、最终 state、场景自己的第五项），全部零差异才通过。
   事件序列已由阶段 2 的事件总线接管，不再对黄金文件；
3. SSE 末帧必须是 ``done``；场景标了 ``expect_error`` 的必须是 ``error``（防「两边一起出错」也算一致）；
4. 主流至少有一帧 ``token``（``stream_checks.assert_streamed``）；没有文字输出的场景用 ``no_token_reason``
   豁免并改查 ``stream_frame``。

每次运行都是全新的图、全新的 ``ScriptedDab``、全新的公共现场（``env.parity_env``），驱动的是真实的
``stream_routes._react_event_stream``。需要「用户」介入的场景（提问卡、审批卡）用 ``on_frame``：
每收到一帧 SSE 就交给它（已解析、未归一化），它可以当场答题 / 批准 / 取消。
"""

from __future__ import annotations

import asyncio
import inspect
import json
import logging
from collections import defaultdict
from collections.abc import Awaitable, Callable, Coroutine
from contextlib import AbstractContextManager, ExitStack
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Final

from app.agent.runtime.constants import CONFIG_KEY_CONFIGURABLE, CONFIG_KEY_RECURSION_LIMIT, CONFIGURABLE_THREAD_ID
from app.agent.runtime.testing.bounded import dump_tasks
from app.agent.runtime.testing.env import HostStub, parity_env
from app.agent.runtime.testing.recorders import (
    SSE_PREFIX,
    Normalizer,
    RecordingGraph,
    jsonable,
    parse_sse,
    parse_sse_lanes,
)
from app.agent.runtime.testing.scripted_dab import Router, Script, ScriptedDab
from app.agent.runtime.testing.stream_checks import assert_streamed, last_frame_type

GOLDEN_DIR: Final = Path(__file__).resolve().parent.parent / "testdata" / "parity"
DEFAULT_THREAD: Final = "thread-parity"
GOLDEN_SECTIONS: Final = ("wire", "sse", "state", "extra")
_LOGGER_NAME: Final = "test.runtime.parity"
#: 差异说明里每项最多展示的字符数。
_DIFF_PREVIEW: Final = 600
#: 两个字符串不同时，在第一处不同字符前后各展示的字符数（wire 请求体是整段 JSON 文本）。
_DIFF_CONTEXT: Final = 120
#: 下钻 dict 时先比的键：帧 / 事件的类型不同时直接报类型，不报字母序更靠前的字段。
_FIRST_KEYS: Final = ("type", "event", "name")
#: 一个场景单引擎跑一遍（含 verify）的上限；超时即取消并报失败，不挂住整轮全量（维护者 11-30）。
RUN_TIMEOUT_SECONDS: Final = 60
#: 超时取消后等清理退出的上限；再不退出就丢下它直接报失败。
CANCEL_GRACE_SECONDS: Final = 5


@dataclass
class RunContext:
    """一次运行的现场：场景的回调通过它拿到 DAB、宿主桩、取消开关和自定义信号。"""

    dab: ScriptedDab
    cancel_event: asyncio.Event
    host: HostStub = field(default_factory=HostStub)
    #: 场景自己记的东西（如阻塞工具的 finally 记录），可在 ``verify`` 里断言。
    notes: list[Any] = field(default_factory=list)
    signals: defaultdict[str, asyncio.Event] = field(default_factory=lambda: defaultdict(asyncio.Event))


def default_config(thread_id: str) -> dict[str, Any]:
    """同 ``invocation.prepare_invocation`` 的 config_dict。"""
    from app.api.agent.deps import GRAPH_RECURSION_LIMIT

    return {
        CONFIG_KEY_CONFIGURABLE: {CONFIGURABLE_THREAD_ID: thread_id},
        CONFIG_KEY_RECURSION_LIMIT: GRAPH_RECURSION_LIMIT,
    }


@dataclass
class Scenario:
    name: str
    #: 构图。参数是本次运行的现场。
    build_graph: Callable[[RunContext], Any]
    initial_state: Callable[[], dict[str, Any]]
    dab_turns: Callable[[], Script]
    config: Callable[[str], dict[str, Any]] = default_config
    #: 多道脚本时按请求体分道（``scripted_dab.route_by_marker``）。
    router: Router | None = None
    #: 额外打桩（注册表、子代理依赖等）；进入顺序在公共现场与 DAB 之后、构图之前。
    patches: Callable[[RunContext], AbstractContextManager[Any]] | None = None
    #: 与流并发跑的驱动（例如等到 DAB 挂起后 set ``cancel_event``）。
    trigger: Callable[[RunContext], Awaitable[None]] | None = None
    #: 每帧 SSE 的回调（参数是解析后的 dict），用来扮演用户答题 / 审批。
    on_frame: Callable[[RunContext, dict[str, Any]], Awaitable[None] | None] | None = None
    #: 流结束后、离开现场前的收尾与断言（不进记录）。后台子代理 / 团队成员
    #: 这类活得比父流久的场景在这里等它们收尾，免得现场拆掉之后还在跑。
    verify: Callable[[RunContext], Awaitable[None] | None] | None = None
    #: 场景自己要比的第五项（如团队成员写回实例记忆的参数）；在 ``verify`` 之后取，归一化后入记录。
    extra: Callable[[RunContext], Any] | None = None
    #: 打开缓存元数据能力（skill 结果重试、409 rebase、缓存边界提交要）。
    capability: bool = False
    thread_id: str = DEFAULT_THREAD
    stream_id: str | None = None
    #: 本场景应以 ``error`` 帧收尾（默认应以 ``done`` 收尾）。
    expect_error: bool = False
    #: 整段跑一遍的限时；靠某帧触发、触发不到就会挂住的场景（如首个 token 就取消）给短一些，快速失败。
    timeout_seconds: float = RUN_TIMEOUT_SECONDS
    #: 主流没有文字输出的场景写明理由（纯工具调用、模型调用全是隐藏的等），豁免「至少一帧 token」。
    no_token_reason: str = ""
    #: 豁免 token 后改查的流式帧类型（如纯工具调用查 ``tool_delta``）；``None`` = 模型输出不进主流，不查。
    stream_frame: str | None = None
    #: SSE 按道分开比（``recorders`` 模块说明）。只给后台子代理 / 并行成员这类和主流真并发的场景开；
    #: 前台子代理的帧夹在父工具开始 / 结束之间，这个先后要比，不开。
    lanes: bool = False


@dataclass
class ParityRecord:
    wire: list[Any]
    #: 开 ``lanes`` 时是 ``{道名: [...]}``。
    sse: Any
    state: Any
    extra: Any = None

    def to_json(self) -> dict[str, Any]:
        return json.loads(json.dumps(asdict(self), ensure_ascii=False, default=str))


def _quiet_logger() -> logging.Logger:
    log = logging.getLogger(_LOGGER_NAME)
    log.addHandler(logging.NullHandler())
    log.propagate = False
    return log


async def record(scenario: Scenario) -> dict[str, Any]:
    """跑一遍场景，返回归一化后的记录（JSON 形状，可直接与黄金文件比较）。"""
    from app.api.agent.stream_routes import _react_event_stream

    dab = ScriptedDab(scenario.dab_turns(), router=scenario.router)
    ctx = RunContext(dab=dab, cancel_event=asyncio.Event())
    with ExitStack() as stack:
        ctx.host = stack.enter_context(
            parity_env(scenario.thread_id, stream_id=scenario.stream_id, capability=scenario.capability)
        )
        stack.enter_context(ctx.dab.installed())
        if scenario.stream_id is not None:
            _register_stream(scenario.stream_id, ctx.cancel_event)
        if scenario.patches is not None:
            stack.enter_context(scenario.patches(ctx))
        graph = RecordingGraph(scenario.build_graph(ctx))
        stream = _react_event_stream(
            graph=graph,
            initial_state=scenario.initial_state(),
            config_dict=scenario.config(scenario.thread_id),
            cancel_event=ctx.cancel_event,
            thread_id=scenario.thread_id,
            log=_quiet_logger(),
            stream_id=scenario.stream_id,
        )
        trigger = asyncio.create_task(scenario.trigger(ctx)) if scenario.trigger is not None else None
        try:
            frames = await _run_bounded(_consume_and_verify(stream, scenario, ctx), scenario, ctx)
        finally:
            if trigger is not None:
                trigger.cancel()
                await asyncio.gather(trigger, return_exceptions=True)
        extra = jsonable(scenario.extra(ctx)) if scenario.extra is not None else None
    if ctx.dab.overruns:
        raise AssertionError(f"{scenario.name} 脚本写错或分道失败：" + "；".join(ctx.dab.overruns))
    normalizer = Normalizer()
    wire = [
        {"lane": call.lane, "path": call.path, "body": normalizer.text(call.body.decode("utf-8"))}
        for call in ctx.dab.lane_calls()
    ]
    sse = parse_sse_lanes(frames, normalizer) if scenario.lanes else parse_sse(frames, normalizer)
    state = normalizer.value(jsonable(graph.final_state))
    extra = normalizer.value(extra)
    return ParityRecord(wire=wire, sse=sse, state=state, extra=extra).to_json()


def _register_stream(stream_id: str, cancel_event: asyncio.Event) -> None:
    """同生产入口：流 id 登记到取消表（后台子代理 / 团队成员据此找父流）。表是 ``parity_env`` 换上的空表。"""
    from app.api.agent import cancel_state

    cancel_state._stream_cancel_events[stream_id] = cancel_event


async def _consume_and_verify(stream: Any, scenario: Scenario, ctx: RunContext) -> list[str]:
    frames = await _consume(stream, scenario, ctx)
    if scenario.verify is not None and inspect.isawaitable(settled := scenario.verify(ctx)):
        await settled
    return frames


async def _run_bounded(body: Coroutine[Any, Any, list[str]], scenario: Scenario, ctx: RunContext) -> list[str]:
    """限时跑一遍：到时先落盘全部 task 的 await 链再取消；取消后的清理也限时，卡住照样报失败、不挂住全量。"""
    label, limit = scenario.name, scenario.timeout_seconds
    task = asyncio.create_task(body)
    done, _ = await asyncio.wait({task}, timeout=limit)
    if task in done:
        return task.result()
    dump = dump_tasks(label)
    task.cancel()
    await asyncio.wait({task}, timeout=CANCEL_GRACE_SECONDS)
    stuck = "" if task.done() else f"；取消后 {CANCEL_GRACE_SECONDS}s 清理仍未退出"
    raise AssertionError(
        f"{label} {limit}s 内没跑完{stuck}；DAB：{ctx.dab.progress()}；全部 task 的 await 链：{dump}"
    )


async def _consume(stream: Any, scenario: Scenario, ctx: RunContext) -> list[str]:
    frames: list[str] = []
    async for frame in stream:
        frames.append(frame)
        if scenario.on_frame is None or not frame.startswith(SSE_PREFIX):
            continue
        result = scenario.on_frame(ctx, json.loads(frame[len(SSE_PREFIX) :].strip()))
        if inspect.isawaitable(result):
            await result
    return frames


def _preview(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False)[:_DIFF_PREVIEW]


def _first_difference(left: Any, right: Any, path: str) -> str | None:
    """逐层下钻到第一处不同的叶子，报它的路径（如 ``state.context_cycle.started_at_ms``）和两边的值。

    只预览整块的话，大 dict 的差异常落在截断之外（批 1 的 25 个「两遍不一致」都看不出差在哪）。
    """
    if left == right:
        return None
    if isinstance(left, dict) and isinstance(right, dict):
        keys = sorted(set(left) | set(right), key=str)
        for key in [*(key for key in _FIRST_KEYS if key in keys), *(key for key in keys if key not in _FIRST_KEYS)]:
            if key not in left or key not in right:
                side, value = ("左缺", right[key]) if key not in left else ("右缺", left[key])
                return f"{path}.{key} {side}：{_preview(value)}"
            if (found := _first_difference(left[key], right[key], f"{path}.{key}")) is not None:
                return found
    if isinstance(left, list) and isinstance(right, list):
        for index, (a, b) in enumerate(zip(left, right, strict=False)):
            if (found := _first_difference(a, b, f"{path}[{index}]")) is not None:
                return found
        return f"{path} 长度 {len(left)} != {len(right)}"
    if isinstance(left, str) and isinstance(right, str):
        return _string_difference(left, right, path)
    return f"{path}: {_preview(left)} != {_preview(right)}"


def _string_difference(left: str, right: str, path: str) -> str:
    """长字符串（如 wire 请求体）报第一处不同字符的位置和前后文字，整段预览会被截断在差异之前。"""
    index = next((i for i, (a, b) in enumerate(zip(left, right, strict=False)) if a != b), min(len(left), len(right)))
    start = max(0, index - _DIFF_CONTEXT)
    end = index + _DIFF_CONTEXT
    return f"{path} 第 {index} 字符起不同：{left[start:end]!r} != {right[start:end]!r}"


def diff_records(left: dict[str, Any], right: dict[str, Any], sections: tuple[str, ...] = GOLDEN_SECTIONS) -> list[str]:
    found = []
    for section in sections:
        if (difference := _first_difference(left.get(section), right.get(section), section)) is not None:
            found.append(difference)
    return found


def golden_path(name: str) -> Path:
    return GOLDEN_DIR / f"{name}.json"


async def assert_parity(scenario: Scenario) -> None:
    from app.api.agent.sse import SSE

    path = golden_path(scenario.name)
    assert path.exists(), f"{scenario.name}：没有黄金文件 {path.name}"
    expected = json.loads(path.read_text(encoding="utf-8"))
    actual = await record(scenario)
    want = SSE.ERROR if scenario.expect_error else SSE.DONE
    assert (last := last_frame_type(actual["sse"])) == want, f"{scenario.name}：末帧是 {last}，应为 {want}"
    assert_streamed(scenario.name, actual["sse"], scenario.no_token_reason, scenario.stream_frame)
    differences = diff_records(expected, actual)
    assert not differences, f"{scenario.name}：与黄金文件不一致\n" + "\n".join(differences)
