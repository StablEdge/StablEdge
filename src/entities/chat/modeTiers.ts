/**
 * 会话档位常量与 UI 档位 → wire 契约的映射（单一来源）。
 *
 * 五档切换器取值：Agent Lite（缺省，wire "agent"）/ Agent Complex
 * （UI 专属值 "complex"，wire 上映射 `chat_mode: "agent"` + `harness: true`）/
 * 任务（UI 专属值 "task"，映射 `chat_mode: "agent"` + `task_builder: true`）/
 * Chat / Plan。sidecar 侧的生效裁决在 `mode_policy.resolve_harness`
 * （chat 强制 harness 无效 + 进程级保底开关）。
 */
import type { ChatMode, UiChatMode } from "./types";

/** Agent Complex 档的 UI 取值（不是 wire 值，发送边界必须经 toWireChatMode）。 */
export const UI_MODE_COMPLEX = "complex" as const;

/** 任务档的 UI 取值：对话内搭建任务中心的任务图（sidecar task_builder 管线）。 */
export const UI_MODE_TASK = "task" as const;

/** 专注档的 UI 取值：wire 上是 Agent Lite，另带 `focus`（用户手写的 system prompt）。 */
export const UI_MODE_FOCUS = "focus" as const;

export interface WireChatMode {
  chatMode: ChatMode;
  harness: boolean;
  taskBuilder: boolean;
}

/** UI 档位 → `{ chat_mode, harness, task_builder }` wire 契约的映射（唯一换算点）。 */
export function toWireChatMode(mode: UiChatMode): WireChatMode {
  if (mode === UI_MODE_COMPLEX) {
    return { chatMode: "agent", harness: true, taskBuilder: false };
  }
  if (mode === UI_MODE_TASK) {
    return { chatMode: "agent", harness: false, taskBuilder: true };
  }
  if (mode === UI_MODE_FOCUS) {
    return { chatMode: "agent", harness: false, taskBuilder: false };
  }
  return { chatMode: mode, harness: false, taskBuilder: false };
}

/** 与 Sidecar `resolved_mode_signature` 完全一致的 canonical 模式签名。 */
export function toModeSignature(mode: UiChatMode): string {
  if (mode === UI_MODE_COMPLEX) return "agent:complex";
  if (mode === UI_MODE_TASK) return "agent:task_builder";
  if (mode === UI_MODE_FOCUS) return "agent:focus";
  if (mode === "agent") return "agent:lite";
  return mode;
}
