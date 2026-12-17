"""子代理子图的总线事件 → worker_* 自定义事件的翻译层。

从 ``delegate.py`` 下沉(体量治理):delegate 只负责"换消费方式 + 结果
提取",事件翻译的全部细节在本模块。

子图经 ``eventbus.graph_run.open_graph_run`` 跑一次：事件是 ``BusEvent``，最终 state 取 ``run.final_state``
（不再从根 chain 的结束事件里抓）。把模型流/工具事件翻译为
``worker_thinking`` / ``worker_token`` / ``worker_tool_start`` /
``worker_tool_result`` 四类自定义事件经 ``emit`` 回调外发,**每帧带
worker_id**,前端据此路由写入对应隐藏子线程。

翻译逻辑复用主流的 ``stream_chunks`` 纯函数(单一来源):chunk 归一化、
工具入参序列化、超长输出截断都与主 agent 帧同口径。
"""

from __future__ import annotations

import logging
from typing import Any

from app.agent.constants import tool_error_text
from app.agent.eventbus.constants import (
    DATA_CHUNK,
    DATA_ERROR_MESSAGE,
    DATA_INPUT,
    DATA_OUTPUT,
    KIND_CUSTOM,
    KIND_MODEL_DELTA,
    KIND_MODEL_END,
    KIND_TOOL_END,
    KIND_TOOL_ERROR,
    KIND_TOOL_START,
    META_TOOL_CALL_ID,
)
from app.agent.eventbus.events import BusEvent
from app.agent.eventbus.graph_run import open_graph_run
from app.agent.eventbus.names import (
    CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT,
    CUSTOM_EVENT_WORKER_THINKING,
    CUSTOM_EVENT_WORKER_TOKEN,
    CUSTOM_EVENT_WORKER_TOOL_RESULT,
    CUSTOM_EVENT_WORKER_TOOL_START,
)
from app.agent.services.repaired_arguments import with_call_notices
from app.api.agent.sse import SSE
from app.api.agent.stream_chunks import (
    _normalize_chunk,
    _serialize_tool_input,
    _truncate_tool_output,
)
from app.api.agent.stream_event_policy import is_hidden_llm_run
from app.ipc.generated_constants import TOOL_RESULT_FRAME_EXECUTED_FIELD

logger = logging.getLogger(__name__)
_FIRST_OUTPUT_KINDS = frozenset({KIND_MODEL_DELTA, KIND_MODEL_END})
_TOOL_RESULT_KINDS = frozenset({KIND_TOOL_END, KIND_TOOL_ERROR})


class _ToolEventDedup:
    """同一 ``tool_call_id`` 的开始 / 结果各只外发一次。

    ``restrict_tool_actions`` 生成的受限工具是同名外壳，内部再 ``ainvoke`` 原工具：一次调用会冒出
    两组 tool_start / tool_end，``tool_call_id`` 相同（内层工具 scope 继承外层的 tool_call_id）。前端子线程
    按到达顺序追加段，两组事件就落成两份（Internal 11-01 统计 15,928 行）。没有 tool_call_id、
    退回 run_id 的事件本身互不相同，不受影响。
    """

    def __init__(self) -> None:
        self._started: set[str] = set()
        self._finished: set[str] = set()

    def first_start(self, call_id: str) -> bool:
        if call_id in self._started:
            return False
        self._started.add(call_id)
        return True

    def first_result(self, call_id: str) -> bool:
        if call_id in self._finished:
            return False
        self._finished.add(call_id)
        return True


def _call_id(event: BusEvent) -> Any:
    return event.merged_metadata().get(META_TOOL_CALL_ID) or event.run_id


async def consume_subagent_events(
    sub_graph: Any,
    initial_state: dict,
    sub_config: dict,
    *,
    worker_id: str,
    emit,
    on_custom=None,
    before_start=None,
    on_first_model_output=None,
) -> dict:
    """驱动子图执行并实时外发 worker_* 事件;返回子图最终 state。

    :param emit: ``async (event_name: str, data: dict) -> None``——delegate 的
        ``_emit`` 闭包(走 ``dispatch``,发送失败降级 debug
        日志不中断执行)。
    :param on_custom: ``async (name: str, data: dict) -> None``——子图里派发的自定义
        事件(审批、用量等)。只有不挂父流回调的后台子图需要它代为外发。
    :param before_start: ``async () -> None``——子图启动前等待(上下文 Fork 的错峰发出)。
        放在这里而不是调用方,是为了让等待也落在可被用户单独中止的子任务里。
    :param on_first_model_output: ``() -> None``——子图首次收到模型输出(流分片或整条
        回复)时调用一次。
    :returns: 子图最终 state(图无 checkpointer,这是唯一的终态来源;没跑出终态时为空 dict)。
        异常照常向上抛,由 delegate 的 worker_done(success=False) 路径兜底。
    """
    dedup = _ToolEventDedup()
    if before_start is not None:
        await before_start()
    run = open_graph_run(sub_graph, initial_state, config=sub_config)
    async for event in run:
        if is_hidden_llm_run(event):
            # 子代理自己压缩上下文时，摘要明文同样不能作为 worker_token 写进子线程。
            continue
        kind = event.kind
        name = event.name
        if on_first_model_output is not None and kind in _FIRST_OUTPUT_KINDS:
            on_first_model_output()
            on_first_model_output = None

        if kind == KIND_MODEL_DELTA:
            chunk = event.data.get(DATA_CHUNK)
            if chunk is None:
                continue
            for evt in _normalize_chunk(chunk):
                if evt["type"] == SSE.THINKING:
                    await emit(
                        CUSTOM_EVENT_WORKER_THINKING,
                        {"worker_id": worker_id, "content": evt["content"]},
                    )
                elif evt["type"] == SSE.TOKEN:
                    await emit(
                        CUSTOM_EVENT_WORKER_TOKEN,
                        {"worker_id": worker_id, "content": evt["content"]},
                    )
                # TOOL_DELTA 增量不外发:子线程视图按 tool_start/result 卡片
                # 渲染即可,逐 token 的工具入参流只会放大帧量。
        elif kind == KIND_TOOL_START:
            tool_input = event.data.get(DATA_INPUT, {})
            call_id = _call_id(event)
            if not dedup.first_start(str(call_id or "")):
                continue
            await emit(
                CUSTOM_EVENT_WORKER_TOOL_START,
                {
                    "worker_id": worker_id,
                    "tool": name,
                    "call_id": call_id,
                    "input": _serialize_tool_input(tool_input),
                },
            )
        elif kind in _TOOL_RESULT_KINDS:
            # 抛异常的工具只发 tool_error：漏掉它，子线程视图里那张工具卡片就
            # 永远停在「执行中」，失败原因也不会随事件外发。
            data = event.data
            raw_output = (
                str(data.get(DATA_OUTPUT, ""))
                if kind == KIND_TOOL_END
                else tool_error_text(name, str(data.get(DATA_ERROR_MESSAGE, "")))
            )
            call_id = _call_id(event)
            if not dedup.first_result(str(call_id or "")):
                continue
            await emit(
                CUSTOM_EVENT_WORKER_TOOL_RESULT,
                {
                    "worker_id": worker_id,
                    "tool": name,
                    "call_id": call_id,
                    "output": _truncate_tool_output(
                        with_call_notices(raw_output, event.merged_metadata(), name, data.get(DATA_INPUT))
                        if kind == KIND_TOOL_END
                        else raw_output
                    ),
                },
            )
        elif kind == KIND_CUSTOM and name == CUSTOM_EVENT_UNEXECUTED_TOOL_RESULT:
            # 被守门 / 预检拦下的调用没有 tool_end，只有这帧；转成 worker_tool_result，
            # 子线程卡片才不会停在「执行中」。另带 executed=False，卡片显示「未执行」；
            # 执行过的结果（上面的分支）不带该字段，payload 与以前逐字节一致。
            data = event.data
            call_id = str(data.get("call_id") or "")
            if call_id and dedup.first_result(call_id):
                await emit(
                    CUSTOM_EVENT_WORKER_TOOL_RESULT,
                    {
                        "worker_id": worker_id,
                        "tool": str(data.get("tool") or ""),
                        "call_id": call_id,
                        "output": _truncate_tool_output(str(data.get("output") or ""), escape_rules=False),
                        TOOL_RESULT_FRAME_EXECUTED_FIELD: False,
                    },
                )
        elif kind == KIND_CUSTOM and on_custom is not None:
            data = event.data
            await on_custom(name, data if isinstance(data, dict) else dict(data))

    return run.final_state or {}
