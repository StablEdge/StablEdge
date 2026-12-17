"""模型层、工具层的发射函数（阶段2 对齐稿 §3.3、§3.4；阶段3 的原生外壳照这个接）。

- 模型：``ModelRun`` 一次调用一个 run。``start`` → 每个分片一次 ``delta``（空 content 的也发）→ ``end``；
  出错发 ``model_error``（消费端不出帧）。模型 run 不压栈，只作为事件的末层 scope：流式调用是
  异步生成器，在里面改 ContextVar 会跨 context 复原出错。
- 工具：``tool_run`` 压一层工具 scope，块内 ``dispatch`` 出来的 custom 事件自动带上 ``tool_call_id``。

本模块不 import ``langchain_core``：分片和消息原样放进 ``data``，``BusEvent.to_json`` 统一编码。
"""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from typing import Any

from app.agent.eventbus.constants import (
    DATA_CHUNK,
    DATA_CONTINUATION,
    DATA_ERROR_MESSAGE,
    DATA_ERROR_TYPE,
    DATA_HIDDEN,
    DATA_INPUT,
    DATA_MESSAGE,
    DATA_METADATA,
    DATA_MODEL,
    DATA_OUTPUT,
    KIND_MODEL_DELTA,
    KIND_MODEL_END,
    KIND_MODEL_ERROR,
    KIND_MODEL_START,
    KIND_TOOL_END,
    KIND_TOOL_ERROR,
    KIND_TOOL_START,
    MODEL_MESSAGE_ID_PREFIX,
    SCOPE_MODEL,
    SCOPE_TOOL,
)
from app.agent.eventbus.events import Scope
from app.agent.eventbus.scope import continuation_now, emit, hidden_now, new_run_id, run_scope


def model_message_id(run_id: str) -> str:
    """模型消息的 id：``lc_run--<run_id>``（后台压缩切点据此反查迭代号，对齐稿 F4）。"""
    return f"{MODEL_MESSAGE_ID_PREFIX}{run_id}"


def run_id_of_message_id(message_id: str) -> str:
    """``model_message_id`` 的逆；不是这种格式时返回空串。"""
    return message_id[len(MODEL_MESSAGE_ID_PREFIX) :] if message_id.startswith(MODEL_MESSAGE_ID_PREFIX) else ""


class ModelRun:
    """一次模型调用。``model`` 是逻辑模型 id，不含供应商分支。"""

    def __init__(self, model: str) -> None:
        self.run_id = new_run_id()
        self.model = model
        self.hidden = hidden_now()
        self.continuation = continuation_now()
        self._leaf = Scope(run_id=self.run_id, kind=SCOPE_MODEL, name=model, hidden=self.hidden)

    @property
    def message_id(self) -> str:
        return model_message_id(self.run_id)

    def _data(self, extra: Mapping[str, Any]) -> dict[str, Any]:
        data = dict(extra)
        if self.hidden:
            data[DATA_HIDDEN] = True
        if self.continuation:
            data[DATA_CONTINUATION] = True
        return data

    def _emit(self, kind: str, extra: Mapping[str, Any]) -> None:
        emit(kind, self.model, data=self._data(extra), run_id=self.run_id, leaf=self._leaf)

    def start(self) -> None:
        self._emit(KIND_MODEL_START, {DATA_MODEL: self.model})

    def delta(self, chunk: Any) -> None:
        self._emit(KIND_MODEL_DELTA, {DATA_CHUNK: chunk})

    def end(self, message: Any) -> None:
        self._emit(KIND_MODEL_END, {DATA_MESSAGE: message})

    def error(self, exc: BaseException) -> None:
        self._emit(KIND_MODEL_ERROR, _error_data(exc, None))


def _error_data(exc: BaseException, message: str | None) -> dict[str, Any]:
    return {DATA_ERROR_TYPE: type(exc).__name__, DATA_ERROR_MESSAGE: str(exc) if message is None else message}


class ToolRun:
    """一次工具调用；``metadata`` 是本次调用的 wire call / deferred 等字段，取代 LC 事件的 ``metadata``。"""

    def __init__(self, scope: Scope, tool_call_id: str, tool_input: Any, metadata: Mapping[str, Any]) -> None:
        self.scope = scope
        self.tool_call_id = tool_call_id
        self._input = tool_input
        self._metadata = dict(metadata)

    @property
    def run_id(self) -> str:
        return self.scope.run_id

    def _emit(self, kind: str, extra: Mapping[str, Any]) -> None:
        data = {DATA_INPUT: self._input, DATA_METADATA: self._metadata, **extra}
        emit(kind, self.scope.name, data=data, run_id=self.run_id, tool_call_id=self.tool_call_id)

    def start(self) -> None:
        self._emit(KIND_TOOL_START, {})

    def end(self, output: Any) -> None:
        self._emit(KIND_TOOL_END, {DATA_OUTPUT: output})

    def error(self, exc: BaseException, *, message: str | None = None) -> None:
        """``message`` 由工具层传 ``describe_tool_error(exc)``：消费端用它拼回执，和现在拿异常对象拼的一致。"""
        self._emit(KIND_TOOL_ERROR, _error_data(exc, message))


@contextmanager
def tool_run(
    name: str,
    *,
    tool_call_id: str,
    tool_input: Any,
    metadata: Mapping[str, Any] | None = None,
) -> Iterator[ToolRun]:
    """压一层工具 scope 并发 ``tool_start``；``end`` / ``error`` 由调用方按结果发（异常不自动发）。"""
    with run_scope(SCOPE_TOOL, name, tool_call_id=tool_call_id) as scope:
        run = ToolRun(scope, tool_call_id, tool_input, metadata or {})
        run.start()
        yield run
