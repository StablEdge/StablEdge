/**
 * P10-5b 评审收口（finding 1 / finding 2）：abort 链路真实命中的旁路证据通道。
 *
 * **问题背景**：`stopStreaming` 在 [sendActions.ts](../../stores/chatActions/sendActions.ts)
 * 是同步路径——点停止后立即解绑主 stream listener、立即把 `isStreaming`
 * 置为 false。这意味着即使 host `agent_abort_stream` Rust 命令失败、
 * sidecar `/cancel` 没命中、fake stream 从未 emit aborted done，前端 UI
 * 也会立刻"看起来已停止"——P10-5b spec 若只观察 UI 副作用会**假绿**。
 *
 * **解决思路**：与主 listener **解耦**的旁路 listener，独立订阅
 * `EVENT.HOST.AGENT_STREAM`。每帧 `done` 终结帧把 `stream_id` / `reason`
 * 与 `e2e_fake_sidecar` 标记字面量写到 `<body data-e2e-last-stream-event>`，
 * 让 spec 断言 abort 帧确实端到端抵达前端。`stopStreaming` 解绑主 listener
 * 不影响本旁路通道。
 *
 * **finding 2 的关键字段 `e2e_fake_sidecar`**：sidecar fake stream 在
 * [`stream_routes_fake.py::_FAKE_ABORTED_DONE_FRAME`] 里给 aborted done 帧
 * 加这个字段；生产路径 [`cancel_state._ABORTED_DONE_FRAME`] **不**带；
 * Tauri host 在 abort 兜底分支自合成的 done 帧（[`emit_abort_done`]）也
 * **不**带。spec 的强判据用 `reason="aborted" && e2e_fake_sidecar===true`
 * 锁住 abort 帧来源，host synth 兜底不可能蒙混过关——评审 finding 2 的
 * 核心修正点。
 *
 * **生产安全性（评审 finding 3 收口）**：
 *   - 只写 `type` / `streamId` / `reason` / `e2eFakeSidecar` 四个字面量
 *     字段；**不**写 `message`（错误正文）/ `content`（token 文本）/
 *     `text`（status 文本）等用户内容字段。隐私零泄漏。
 *   - 写入 `body.dataset` 是 O(1) 字符串赋值，每帧开销可忽略；正常 chat
 *     一次会话最多触发 1~2 次 done（每条消息一次），开销忽略。
 *   - 生产代码路径**无人**读取 `data-e2e-last-stream-event`——dataset 写入
 *     是单向输出通道，不会反向影响业务行为；删除该 attribute 不影响产品。
 *   - 仅在 `document.body` 存在时才挂载；窗口卸载、SSR 等极端场景下静默
 *     no-op 不抛异常。
 *
 * **不替代 chatStore 主 listener**：本 hook 的职责仅限"把 done 终结帧的
 * 元数据落到 DOM 供 spec 观测 abort 链路"。所有渲染、内容处理、`error`
 * 帧的用户提示、scheduleSave 仍由主 listener 负责。本 hook **故意只看
 * `done` 帧而不看 `error` 帧**——`error.message` 是真实用户内容，落到
 * 全局 dataset 会破坏隐私边界；spec 也不需要观察 error 帧（abort 主断言
 * 走的是 `done.reason="aborted"` 路径）。
 */
import { useEffect } from "react";
import {
  EVENT,
  SSE_STREAM_ID_FIELD,
  SSE_TYPE_DONE,
  type AgentStreamEvent,
} from "../../platform/events";
import { listenHostEvent, type UnlistenFn } from "../../platform/listen";

/** sidecar fake stream 的 abort 标记字段名。需与 `stream_routes_fake.py::_FAKE_ABORTED_DONE_FRAME` 对齐。 */
const FAKE_SIDECAR_FIELD = "e2e_fake_sidecar" as const;

/** `<body data-e2e-last-stream-event>` 写入的 JSON 形态。spec 解析后断言 `reason` + `e2eFakeSidecar`。 */
interface LastStreamEventSnapshot {
  /** 终结帧类型：仅 `done`——`error` 帧故意不记录，避免 `message` 泄漏到全局 dataset。 */
  type: typeof SSE_TYPE_DONE;
  /** sidecar / host 注入的 `stream_id` 字段；spec 用来区分多次发送。 */
  streamId: string;
  /** `done.reason` 字段；正常完成为 null，aborted 为 `"aborted"`。 */
  reason: string | null;
  /**
   * sidecar fake stream 标记。`true` 表示该 done 帧来自 sidecar fake 路径
   * （经 host SSE 转发到前端），`false` / 缺失表示帧来自 host `emit_abort_done`
   * 自合成兜底或生产路径。spec 用此字段证明 sidecar `/cancel` →
   * `cancel_event.set` → fake stream yield 边界 emit aborted done 全链路命中。
   */
  e2eFakeSidecar: boolean;
}

function writeSnapshot(snapshot: LastStreamEventSnapshot): void {
  if (typeof document === "undefined" || !document.body) {
    return;
  }
  try {
    document.body.dataset.e2eLastStreamEvent = JSON.stringify(snapshot);
  } catch {
    // dataset 赋值在标准 webview 不应失败；极端情况下静默忽略，不打断流处理。
  }
}

export function useAgentStreamE2eObserver(): void {
  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    let cancelled = false;

    listenHostEvent(EVENT.HOST.AGENT_STREAM, (event) => {
      const evt = event.payload as AgentStreamEvent | null;
      if (!evt) return;
      // 仅观察 `done` 终结帧。`error` 帧的 `message` 字段是真实用户/系统
      // 内容，落到全局 dataset 会破坏隐私边界（评审 finding 3）；abort
      // 主断言走 `done.reason="aborted"` 路径，不需要观察 error 帧。
      if (evt.type !== SSE_TYPE_DONE) return;
      const streamId = evt[SSE_STREAM_ID_FIELD];
      if (typeof streamId !== "string" || !streamId) return;

      const reasonRaw = evt.reason;
      const fakeSidecarRaw = evt[FAKE_SIDECAR_FIELD];

      writeSnapshot({
        type: SSE_TYPE_DONE,
        streamId,
        reason: typeof reasonRaw === "string" ? reasonRaw : null,
        e2eFakeSidecar: fakeSidecarRaw === true,
      });
    })
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // listen 失败时 spec 会因 attribute 永远不出现而 fail-fast，符合预期；
        // 这里保持静默，避免污染主路径错误日志。
      });

    return () => {
      cancelled = true;
      if (unlisten) {
        unlisten();
        unlisten = null;
      }
    };
  }, []);
}
