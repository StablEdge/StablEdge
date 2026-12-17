"""本地核心的 Anthropic 流事件 → sidecar 内部事件（delta / thinking / done / error）。

组件化以后（对齐稿 v0.1 §8.1.2）组件在进程内直接给出事件对象，`data` 和原来一帧 SSE 的 JSON 相同，
不再有 `data:` 行和 `[DONE]`：逐帧 `feed`，流耗尽时 `finish`。

内部事件是 DAB 的流协议，sidecar `stream_events._iter_event_chunks` 吃它（tool_call 累加、name 去重、done 边界的
参数完整性校验、usage 换算都在那里）。Me 没有 DAB，这层翻译照搬 DAB `models/model_hub/llm_stream.py` 的状态机，
补了三处：`redacted_thinking` 块收进 `done.thinking_blocks`；流内 error 帧拍平（`core.errors.flatten_error_frame`）；
`pricing` 帧收进 `done.pricing`（第二段核心才发，见 v0.2 §2.3）。

终态守卫：没见到 `message_stop` 也没有 `stop_reason` 就结束的流不出 `done`，由调用方按 `upstream_disconnect`
抛可重试错误（与 DAB 同口径）。`done` 等到流结束才出，`message_stop` 之后的 pricing 帧不会丢。

输出上限截断：`stop_reason=max_tokens` 结束的流不出 `done`，改出 `max_tokens_truncated` 错误（DAB
`api/llm_routes.py` 同口径；Me 没有 DAB，之前漏了这一步，截断会被当成正常完成）。请求带
`max_tokens_stop=done` 时照常出 `done`（带 `stop_reason=max_tokens`、usage、完整的 thinking_blocks），由 sidecar
接着续写（P-040c，和 DAB 同一个开关）。
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass, field
from typing import Any

from app.llm.proxy.output_limit import normalize_stop_reason

from . import constants as c
from .client import StreamEvent
from .errors import flatten_error_frame
from .response import merge_usage, thinking_block


@dataclass(slots=True)
class _ToolBlock:
    ordinal: int
    tool_id: str
    name: str
    args_emitted: bool = False


@dataclass(slots=True)
class CoreFrameTranslator:
    """一次流一个实例：`feed` 逐帧喂，`finish` 在流耗尽时调用。"""

    usage: dict[str, Any] = field(default_factory=dict)
    stop_reason: str | None = None
    saw_message_stop: bool = False
    finished: bool = False
    pricing: dict[str, Any] | None = None
    #: 请求体的 `max_tokens_stop`：为 `done` 时截断照常出 done。
    max_tokens_stop: str | None = None
    _tools: dict[int, _ToolBlock] = field(default_factory=dict)
    _thinking: dict[int, dict[str, Any]] = field(default_factory=dict)

    def feed_event(self, event: StreamEvent) -> list[dict[str, Any]]:
        """组件给出的一帧；`data` 里没带 `type` 时用事件名补上。"""
        if self.finished or not isinstance(event.data, dict):
            return []
        frame = event.data if event.data.get("type") else {**event.data, "type": event.event}
        return self.feed(frame)

    def finish(self) -> list[dict[str, Any]]:
        """流结束：见过终态就出 `done`；否则什么都不出（调用方报断链）。"""
        if self.finished or not (self.saw_message_stop or self.stop_reason):
            return []
        self.finished = True
        if self.stop_reason == c.STOP_REASON_MAX_TOKENS and self.max_tokens_stop != c.MAX_TOKENS_STOP_DONE:
            return [
                {
                    "type": c.INTERNAL_ERROR,
                    "code": c.CODE_MAX_TOKENS_TRUNCATED,
                    "message": c.MAX_TOKENS_TRUNCATED_MESSAGE,
                    "retryable": False,
                }
            ]
        done: dict[str, Any] = {"type": c.INTERNAL_DONE, "stop_reason": self.stop_reason}
        if self.usage:
            done["usage"] = dict(self.usage)
        blocks = [kept for i in sorted(self._thinking) if (kept := thinking_block(self._thinking[i])) is not None]
        if blocks:
            done["thinking_blocks"] = blocks
        if self.pricing is not None:
            done[c.EVENT_PRICING] = self.pricing
        return [done]

    def feed(self, frame: dict[str, Any]) -> list[dict[str, Any]]:
        if self.finished:
            return []
        kind = frame.get("type")
        if kind == c.EVENT_BLOCK_START:
            return self._block_start(frame)
        if kind == c.EVENT_BLOCK_DELTA:
            return self._block_delta(frame)
        if kind == c.EVENT_BLOCK_STOP:
            return self._block_stop(frame)
        if kind == c.EVENT_MESSAGE_START:
            message = frame.get("message") if isinstance(frame.get("message"), dict) else {}
            merge_usage(self.usage, message.get("usage"))
        elif kind == c.EVENT_MESSAGE_DELTA:
            delta = frame.get("delta") if isinstance(frame.get("delta"), dict) else {}
            if delta.get("stop_reason"):
                self.stop_reason = normalize_stop_reason(delta["stop_reason"])
            merge_usage(self.usage, frame.get("usage"))
        elif kind == c.EVENT_MESSAGE_STOP:
            self.saw_message_stop = True
        elif kind == c.EVENT_PRICING and isinstance(frame.get(c.EVENT_PRICING), dict):
            self.pricing = frame[c.EVENT_PRICING]
        elif kind == c.EVENT_ERROR:
            return [flatten_error_frame(frame)]
        # ping 与未知帧：不产出（ping 只用来喂活空闲计时）。
        return []

    def _tool_event(self, tool: _ToolBlock, arguments: str, *, first: bool = False) -> dict[str, Any]:
        function: dict[str, Any] = {"arguments": arguments}
        if first:
            function["name"] = tool.name
        return {
            "type": c.INTERNAL_DELTA,
            "tool_calls": [{"index": tool.ordinal, "id": tool.tool_id, "function": function}],
        }

    def _block_start(self, frame: dict[str, Any]) -> list[dict[str, Any]]:
        block = frame.get("content_block") if isinstance(frame.get("content_block"), dict) else {}
        index = int(frame.get("index") or 0)
        kind = block.get("type")
        if kind == c.BLOCK_TOOL_USE:
            tool = _ToolBlock(len(self._tools), str(block.get("id") or ""), str(block.get("name") or ""))
            self._tools[index] = tool
            initial = block.get("input")
            arguments = json.dumps(initial, ensure_ascii=False) if isinstance(initial, dict) and initial else ""
            tool.args_emitted = bool(arguments)
            return [self._tool_event(tool, arguments, first=True)]
        if kind in (c.BLOCK_THINKING, c.BLOCK_REDACTED_THINKING):
            self._thinking[index] = dict(block)
            text = str(block.get("thinking") or "") if kind == c.BLOCK_THINKING else ""
            return [{"type": c.INTERNAL_THINKING, "delta": text}] if text else []
        if kind == c.BLOCK_TEXT and block.get("text"):
            return [{"type": c.INTERNAL_DELTA, "delta": str(block["text"])}]
        return []

    def _block_delta(self, frame: dict[str, Any]) -> list[dict[str, Any]]:
        delta = frame.get("delta") if isinstance(frame.get("delta"), dict) else {}
        index = int(frame.get("index") or 0)
        kind = delta.get("type")
        if kind == c.DELTA_TEXT:
            text = str(delta.get("text") or "")
            return [{"type": c.INTERNAL_DELTA, "delta": text}] if text else []
        if kind == c.DELTA_THINKING:
            text = str(delta.get("thinking") or "")
            if not text:
                return []
            block = self._thinking.setdefault(index, {"type": c.BLOCK_THINKING})
            block["thinking"] = str(block.get("thinking") or "") + text
            return [{"type": c.INTERNAL_THINKING, "delta": text}]
        if kind == c.DELTA_SIGNATURE and delta.get("signature"):
            self._thinking.setdefault(index, {"type": c.BLOCK_THINKING})["signature"] = str(delta["signature"])
            return []
        if kind == c.DELTA_INPUT_JSON:
            tool = self._tools.get(index)
            partial = str(delta.get("partial_json") or "")
            if tool is None or not partial:
                return []
            tool.args_emitted = True
            return [self._tool_event(tool, partial)]
        return []

    def _block_stop(self, frame: dict[str, Any]) -> list[dict[str, Any]]:
        tool = self._tools.get(int(frame.get("index") or 0))
        if tool is None or tool.args_emitted:
            return []
        # 无参工具：上游一个参数增量都不发，补 `{}`，下游按「空参数」统一判定。
        tool.args_emitted = True
        return [self._tool_event(tool, c.EMPTY_TOOL_ARGS)]


def translate(events: Iterator[StreamEvent], *, max_tokens_stop: str | None = None) -> Iterator[dict[str, Any]]:
    """同步流：组件事件 → 内部事件，流耗尽时补 `done`（见过终态才补）。"""
    translator = CoreFrameTranslator(max_tokens_stop=max_tokens_stop)
    for event in events:
        yield from translator.feed_event(event)
    yield from translator.finish()


async def atranslate(
    events: AsyncIterator[StreamEvent], *, max_tokens_stop: str | None = None
) -> AsyncIterator[dict[str, Any]]:
    """异步流版 :func:`translate`。"""
    translator = CoreFrameTranslator(max_tokens_stop=max_tokens_stop)
    async for event in events:
        for item in translator.feed_event(event):
            yield item
    for item in translator.finish():
        yield item
