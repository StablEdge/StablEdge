"""**P10-5b** sidecar 测试通道：fake SSE 流。

本模块刻意与 [`stream_routes`] 解耦——所有 fake 模式相关常量与生成器都在
此处单点维护，让生产路径文件保持 < 500 行结构门禁。

**严格守门**：模块级 [`_FAKE_E2E_MODE`] 仅在 `STABLEDGE_E2E_FAKE_LLM=1`
时为真，其它任何值（含未设置）一律 False。开启后 [`stream_routes.stream_message`]
顶部分叉到 [`fake_react_event_stream`]，**绕过** LangGraph + 真实 LLM +
后端代理；用于 P10-5b E2E smoke。

**覆盖与不覆盖**：

- 覆盖：SSE wire 帧（status → token × N → done）、cancel_event 生效语义、
  `_register_stream_cancel` / `_with_cancel_cleanup` 取消机制。
- 不覆盖：`prepare_invocation` ContextVar 副作用、history → LangChain
  messages、scope guard、tool registry、custom event。这些都是
  P10-5b 范围**之外**的真路径，后续切片各自的集成测试负责。
"""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import AsyncIterator

from .sse import REASON_ABORTED, SSE, STATUS_TEXT_THINKING, sse_frame

# **P10-5b** sidecar 测试模式开关。仅当宿主进程把 `STABLEDGE_E2E_FAKE_LLM=1`
# 透传给 sidecar 子进程时为 True；任何其它值（含未设置）一律 False。
#
# 守门：
#   1. 仅在 `STABLEDGE_E2E_FAKE_LLM=1` 时为真；
#   2. 启动期由 `app.main` 一次性 logger.warning 留痕（详见
#      `python/app/main.py` 中 startup 段），异常用户不会无声进入 fake mode；
#   3. 真路径所有依赖（prepare_invocation / graph / scope guard）在 fake 分支
#      中**完全跳过**——fake 模式刻意不假装是真路径，避免给"测试通道为何
#      跑了 graph"造成误诊。
#
# 一次 import 时读 env，不每帧 syscall。修改 env 后必须重启 sidecar 才生效，
# 与桌面端用户期望（重启应用才切环境）一致。
FAKE_E2E_MODE = os.environ.get("STABLEDGE_E2E_FAKE_LLM") == "1"

# fake stream 每帧前的 sleep 时长（秒）。5 帧 × 0.25s ≈ 1.25s 总时长。
#
# 时序设计（P10-5b spec 的 abort 窗口）：
#   - 首帧 ~250ms 到达；
#   - spec `waitUntil` 见到首帧后立刻 click 停止按钮（webdriver actions ~50ms）；
#   - host `agent_abort_stream` 同步 take slot + tx.send(true) + /cancel
#     注入 sidecar；sidecar 在下一 sleep yield 边界（≤250ms）emit
#     `_FAKE_ABORTED_DONE_FRAME`（fake 路径专用 abort 帧，带
#     `e2e_fake_sidecar=True` 标记；与生产路径 `cancel_state._ABORTED_DONE_FRAME`
#     字面层不同，详见下方 [`_FAKE_ABORTED_DONE_FRAME`] 定义）；
#   - host SSE 转发 → front-end → `chatStore` `set({ isStreaming: false })`。
#
# 总 abort 收敛时长 ~500ms < 总流时长 1.25s；尾帧 `..._5` 在第 1.25s 才会
# 被 emit。这给 spec 留出宽裕的窗口在中段命中 abort，且不让 case 时长过长
# 拖累 e2e:smoke 整体时间。
#
# **不要随意降到 0.12s 以下**：第三轮内部走查发现，120ms × 5 帧在
# webdriver 慢机器（CI runner / 冷起 Edge）下偶发让 spec polling 延迟把
# 整流跑满，看不到 abort 中段窗口。锁值放在常量上，spec 时序假设变更时
# 这里同步改一处。
FAKE_STREAM_FRAME_DELAY_SEC = 0.25

# fake stream 的 token 文本前缀。spec 通过 body 文本 substring 命中该前缀
# 判断"首帧已上屏"；尾帧 `..._5` 的存在被 spec 用作"abort 没在中段触发"
# 的反向锁。任何修改都必须同步更新 e2e/specs/sidecar-stream.spec.mjs 的
# `FAKE_TOKEN_PREFIX` / `FAKE_TOKEN_LAST` 常量。
FAKE_TOKEN_PREFIX = "p10-5b-fake-token"
FAKE_TOKEN_COUNT = 5

# **P10-5b 评审收口（finding 2）**：fake 通道专用的 aborted done 帧。
#
# 与 [`cancel_state._ABORTED_DONE_FRAME`] 的差别：本帧额外携带
# `e2e_fake_sidecar=True` 字段。该字段是 sidecar fake 路径的**唯一**标记，
# 生产路径上 `_ABORTED_DONE_FRAME` 没有它、Tauri host `emit_abort_done`
# 自合成的兜底 done 帧也没有它（host 拼帧只塞 `type` / `reason` /
# `stream_id` 三个字段）。
#
# E2E spec 因此可以用 `e2e_fake_sidecar === true` 锁住"aborted done 帧
# **真的**来自 sidecar fake stream 经 sidecar HTTP → host SSE 转发 →
# 前端旁路 listener"——host 自合成 abort 兜底无法蒙混过关。
#
# 字段名故意带 `e2e_` 前缀避免污染生产字段命名空间；前端 / 旁路 listener
# 把它当作宽 SSE payload 的额外字段透传，无需改 `AgentStreamEvent` 类型
# 表面（其 `[key: string]: unknown` index signature 已覆盖）。
_FAKE_ABORTED_DONE_FRAME = sse_frame(
    SSE.DONE,
    reason=REASON_ABORTED,
    e2e_fake_sidecar=True,
)


async def fake_react_event_stream(
    *,
    cancel_event: asyncio.Event,
    log: logging.Logger,
    thread_id: str,
) -> AsyncIterator[str]:
    """**P10-5b 测试通道**：发出确定的 SSE 帧序列，绕过 LangGraph + 真实 LLM。

    仅在 [`FAKE_E2E_MODE`] 为真时被 [`stream_routes.stream_message`] 调用。
    **不**承担任何生产责任：刻意不调 `prepare_invocation` / `_get_engine` /
    `_get_or_compile_graph`，避免 graph 编译期 import / scope guard 抛异常
    拖累 smoke。

    fake 模式只覆盖：

    - SSE wire 帧（`status` → `token` × N → `done`）；
    - cancel_event 生效语义（每帧前检查，命中即 emit
      [`_FAKE_ABORTED_DONE_FRAME`]，**不再**继续吐 token / 正常 done）。

    **不**覆盖：history / model_config / chat_mode / scope guard / tool /
    custom event / mention notify。这些都是 P10-5b 范围**之外**的真路径，
    后续切片各自的集成测试负责。

    时序：
      - 每帧前 `await asyncio.sleep(FAKE_STREAM_FRAME_DELAY_SEC)`；
      - sleep 后再 check cancel——`asyncio.sleep` 是协作式取消点，cancel
        在 sleep 期间被 `_with_cancel_cleanup` 信号传到时也会立刻醒。

    aborted done 帧使用 [`_FAKE_ABORTED_DONE_FRAME`]（带 `e2e_fake_sidecar=True`
    字段）而非生产路径的 [`cancel_state._ABORTED_DONE_FRAME`]——E2E spec
    用 `e2e_fake_sidecar === true` 区分"sidecar 真发的 abort 帧"与"host
    自合成的兜底 abort 帧"。详见模块顶部 [`_FAKE_ABORTED_DONE_FRAME`] 注释。
    """
    try:
        if cancel_event.is_set():
            log.info("Fake stream cancelled before start: thread_id=%s", thread_id)
            yield _FAKE_ABORTED_DONE_FRAME
            return
        yield sse_frame(SSE.STATUS, text=STATUS_TEXT_THINKING)

        for i in range(1, FAKE_TOKEN_COUNT + 1):
            await asyncio.sleep(FAKE_STREAM_FRAME_DELAY_SEC)
            if cancel_event.is_set():
                log.info(
                    "Fake stream cancelled mid-flight at token %d: thread_id=%s",
                    i,
                    thread_id,
                )
                yield _FAKE_ABORTED_DONE_FRAME
                return
            yield sse_frame(SSE.TOKEN, content=f"{FAKE_TOKEN_PREFIX}-{i}")

        yield sse_frame(SSE.DONE)
    except Exception as e:
        log.exception("Fake stream error")
        yield sse_frame(SSE.ERROR, message=str(e))
