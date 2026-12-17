"""差分夹具对主流 SSE 的公共校验：末帧类型、主流必须有流式帧。

``sse`` 是 ``recorders.parse_sse`` / ``parse_sse_lanes`` 的结果：不分道时是帧列表，分道时是 ``{道名: 帧列表}``。
"""

from __future__ import annotations

from typing import Any, Final

from app.agent.runtime.testing.recorders import MAIN_LANE, WORKER_ID_KEY

FRAME_TYPE: Final = "type"
#: 同 ``SSE.TOOL_DELTA``：只出工具调用、没有文字回复的场景改查这类流式帧（``Scenario.stream_frame``）。
FRAME_TOOL_DELTA: Final = "tool_delta"


def main_frames(sse: Any) -> list[dict[str, Any]]:
    """主流的帧：分道时取主道（``done`` / ``error`` 和主模型的流式帧不带 ``worker_id``，在主道）。"""
    return [frame for frame in (sse.get(MAIN_LANE, []) if isinstance(sse, dict) else sse) if isinstance(frame, dict)]


def last_frame_type(sse: Any) -> str | None:
    frames = main_frames(sse)
    return frames[-1].get(FRAME_TYPE) if frames else None


def assert_streamed(name: str, sse: Any, no_token_reason: str, stream_frame: str | None) -> None:
    """主流至少一帧 token；写了 ``no_token_reason`` 的场景改查 ``stream_frame``，为 ``None`` 时不查。

    防模型分片整体没转成流式帧：12-01 LG 全量里 token / thinking / tool_delta 全丢，
    只表现为「和黄金文件第一处不一致」，读不出是流式输出没了。
    """
    from app.api.agent.sse import SSE

    if stream_frame is not None and not no_token_reason:
        raise AssertionError(f"{name}：改查 {stream_frame} 必须同时写 no_token_reason")
    want = stream_frame if no_token_reason else SSE.TOKEN
    if want is None:
        return
    # 不分道的场景里子代理 / 成员的帧也在同一个列表，带 worker_id 的不算主流。
    seen = {frame.get(FRAME_TYPE) for frame in main_frames(sse) if WORKER_ID_KEY not in frame}
    assert want in seen, f"{name}：主流没有 {want} 帧（模型分片没转成流式帧？），帧类型：{sorted(map(str, seen))}"
