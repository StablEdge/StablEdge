/**
 * MCP 工具调用的实时状态：由 `mcp_tool_started` / `mcp_tool_progress` / `mcp_tool_finished` 帧驱动，
 * 按 `tool_call_id` 记在内存里，MCP 工具卡据此显示进度、耗时、错误码与截断标记。
 *
 * 只是展示层的补充：不落库，刷新后工具卡退回按工具结果文本解读（`parseMcpToolError`）。
 * 帧是外部数据，一律按 unknown 缩窄；缺 `tool_call_id` 的帧丢弃。
 */
import { create } from "zustand";
import { SSE_AGENT_EVENT } from "../../../../platform/events";
import {
  MCP_CALL_FIELD as F,
  MCP_CALL_PHASE,
  MCP_CALL_STATE_MAX_ENTRIES,
  MCP_FINISH_STATUS,
  MCP_PROGRESS_MESSAGE_MAX_CHARS,
  type McpCallPhase,
  type McpFinishStatus,
} from "./mcpCallConstants";

export interface McpCallProgress {
  progress: number;
  total: number | null;
  message: string;
}

export interface McpCallState {
  phase: McpCallPhase;
  progress: McpCallProgress | null;
  status: McpFinishStatus | null;
  durationMs: number | null;
  /** `LOCAL_MCP_*` 错误码；仅失败时有。 */
  code: string | null;
  truncated: boolean;
  /** 对话安全档关，宿主没弹卡直接放行。 */
  safetyAutoAllowed: boolean;
  /** 由服务器级「始终允许」放行。 */
  serverRuleAllowed: boolean;
}

const EMPTY: McpCallState = {
  phase: MCP_CALL_PHASE.RUNNING,
  progress: null,
  status: null,
  durationMs: null,
  code: null,
  truncated: false,
  safetyAutoAllowed: false,
  serverRuleAllowed: false,
};

const FINISH_STATUSES: ReadonlySet<string> = new Set(Object.values(MCP_FINISH_STATUS));

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function isFinishStatus(value: unknown): value is McpFinishStatus {
  return typeof value === "string" && FINISH_STATUSES.has(value);
}

/** 去控制字符、压成单行并截断：进度说明来自服务器，不可信。 */
function cleanMessage(value: unknown): string {
  const text = str(value)
    .replace(/\p{Cc}|\p{Cf}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > MCP_PROGRESS_MESSAGE_MAX_CHARS
    ? `${text.slice(0, MCP_PROGRESS_MESSAGE_MAX_CHARS - 1)}…`
    : text;
}

function parseProgress(evt: Record<string, unknown>): McpCallProgress | null {
  const progress = finiteNumber(evt[F.PROGRESS]);
  if (progress === null) return null;
  const total = finiteNumber(evt[F.TOTAL]);
  return {
    progress,
    total: total !== null && total > 0 ? total : null,
    message: cleanMessage(evt[F.MESSAGE]),
  };
}

/** 一帧 → 对该调用状态的更新；不是 MCP 调用帧或缺 call id 时 null。 */
export function mcpCallPatch(
  type: string,
  evt: Record<string, unknown>,
): { callId: string; apply: (prev: McpCallState) => McpCallState } | null {
  const callId = str(evt[F.CALL_ID]);
  if (!callId) return null;
  if (type === SSE_AGENT_EVENT.MCP_TOOL_STARTED) {
    return { callId, apply: () => ({ ...EMPTY }) };
  }
  if (type === SSE_AGENT_EVENT.MCP_TOOL_PROGRESS) {
    const progress = parseProgress(evt);
    if (!progress) return null;
    return {
      callId,
      apply: (prev) => (prev.phase === MCP_CALL_PHASE.FINISHED ? prev : { ...prev, progress }),
    };
  }
  if (type === SSE_AGENT_EVENT.MCP_TOOL_FINISHED) {
    const rawStatus = evt[F.STATUS];
    const status = isFinishStatus(rawStatus) ? rawStatus : MCP_FINISH_STATUS.ERROR;
    const durationMs = finiteNumber(evt[F.DURATION_MS]);
    const code = str(evt[F.CODE]) || null;
    const truncated = evt[F.TRUNCATED] === true;
    const safetyAutoAllowed = evt[F.SAFETY_AUTO_ALLOWED] === true;
    const serverRuleAllowed = evt[F.SERVER_RULE_ALLOWED] === true;
    return {
      callId,
      apply: (prev) => ({
        ...prev,
        phase: MCP_CALL_PHASE.FINISHED,
        status,
        durationMs: durationMs !== null && durationMs >= 0 ? durationMs : null,
        code: status === MCP_FINISH_STATUS.OK ? null : code,
        truncated,
        safetyAutoAllowed,
        serverRuleAllowed,
      }),
    };
  }
  return null;
}

interface McpCallStore {
  calls: Record<string, McpCallState>;
  apply: (type: string, evt: Record<string, unknown>) => void;
  reset: () => void;
}

export const useMcpCallStore = create<McpCallStore>((set) => ({
  calls: {},
  apply: (type, evt) => {
    const patch = mcpCallPatch(type, evt);
    if (!patch) return;
    set((state) => {
      const { [patch.callId]: prev, ...rest } = state.calls;
      const kept = Object.keys(rest);
      // 插入顺序即新旧顺序：超上限时丢最早的。
      const trimmed =
        kept.length >= MCP_CALL_STATE_MAX_ENTRIES
          ? Object.fromEntries(kept.slice(-MCP_CALL_STATE_MAX_ENTRIES + 1).map((k) => [k, rest[k]]))
          : rest;
      return { calls: { ...trimmed, [patch.callId]: patch.apply(prev ?? EMPTY) } };
    });
  },
  reset: () => set({ calls: {} }),
}));

/** 流分发表入口：三个 MCP 帧共用。 */
export function handleMcpCallEvent(evt: Record<string, unknown>): void {
  useMcpCallStore.getState().apply(str(evt.type), evt);
}

export function useMcpCallState(callId: string | undefined): McpCallState | null {
  return useMcpCallStore((state) => (callId ? (state.calls[callId] ?? null) : null));
}
