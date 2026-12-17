import { logger } from "../../platform/log";
import { isCurrentAccountScopeGeneration } from "../../platform/accountScope";
import { sidecarFetch } from "../../platform/sidecar";
import type { ChatState, ThreadContextUsage, UsageScope } from "../chatState";
import type {
  PendingCacheBoundary,
  StoredPlan,
  Thread,
  UiChatMode,
} from "../../entities/chat/types";
import type { ThreadInfo } from "../../generated/commands";
import type { TabReorderPlacement } from "../../shared/ui/WorkspaceTabBar";
import { getSegmentPlan } from "../planHelpers";
import { projectionFromSnapshot } from "../streamHandlers/streamHarness";
import { toModeSignature } from "../../entities/chat/modeTiers";
import type { ChatGet, ChatSet } from "./actionTypes";

type Set = ChatSet;
type Get = ChatGet;

/** 用量环重建数据（sidecar `GET /api/v1/agent/usage/{thread_id}` 的 data）。 */
export interface UsageScopeSnapshot {
  context_tokens: number;
  context_window: number;
  model_key: string;
  cumulative_tokens: number;
  mode_signature?: string;
  usage_segment_id?: string;
  role_usage?: Record<
    string,
    { context_tokens: number; cumulative_tokens: number; model_key: string }
  >;
}

export interface ThreadUsageSnapshot extends UsageScopeSnapshot {
  lifetime?: UsageScopeSnapshot;
  current_segment?: UsageScopeSnapshot;
}

export interface ActiveHarnessSnapshot {
  schema_version: number;
  plan_id: string;
  revision: number;
  lifecycle: "active" | "completed" | "abandoned";
  resumable: boolean;
  current_todo_index: number;
  current_todo_id?: string;
  current_todo_status?: string;
  updated_at?: number;
}

export const _modeTransitionByThread = new Set<string>();

export function modeSignature(mode: UiChatMode): string {
  return toModeSignature(mode);
}

export const LEGACY_USAGE_SEGMENT_ID = "legacy";

export function modeFromSignature(signature: string | null | undefined): UiChatMode | undefined {
  if (signature === "agent:complex") return "complex";
  if (signature === "agent:task_builder") return "task";
  if (signature === "agent:focus") return "focus";
  if (signature === "agent:lite") return "agent";
  if (signature === "chat" || signature === "plan") return signature;
  return undefined;
}

export function emptyUsageScope(): UsageScope {
  return { contextTokens: 0, contextWindow: 0, modelKey: "", cumulativeTokens: 0 };
}

export function usageScopeFromSnapshot(data: UsageScopeSnapshot | undefined): UsageScope {
  if (!data) return emptyUsageScope();
  const roleUsage = Object.fromEntries(
    Object.entries(data.role_usage ?? {}).map(([role, usage]) => [
      role,
      {
        contextTokens: Number(usage.context_tokens) || 0,
        cumulativeTokens: Number(usage.cumulative_tokens) || 0,
        modelKey: usage.model_key || "",
      },
    ]),
  );
  return {
    contextTokens: Number(data.context_tokens) || 0,
    contextWindow: Number(data.context_window) || 0,
    modelKey: data.model_key || "",
    cumulativeTokens: Number(data.cumulative_tokens) || 0,
    ...(Object.keys(roleUsage).length > 0 ? { roleUsage } : {}),
  };
}

export function usageFromSnapshot(
  data: ThreadUsageSnapshot,
  thread: Thread | undefined,
): ThreadContextUsage {
  const currentData = data.current_segment ?? data;
  return {
    currentSegmentId:
      currentData.usage_segment_id || thread?.usageSegmentId || LEGACY_USAGE_SEGMENT_ID,
    modeSignature: currentData.mode_signature || data.mode_signature || thread?.modeSignature || "",
    currentSegment: usageScopeFromSnapshot(currentData),
    lifetime: usageScopeFromSnapshot(data.lifetime ?? data),
  };
}

export function findActiveHarnessPlan(
  segments: ChatState["segmentsByThread"][string],
): StoredPlan | null {
  for (const segment of segments) {
    if (segment.segType !== "plan") continue;
    const plan = getSegmentPlan(segment);
    const runtime = plan?.harnessResume;
    if (plan && runtime?.lifecycle === "active" && runtime.resumable) return plan;
  }
  return null;
}

export async function fetchActiveHarnessPlan(threadId: string): Promise<StoredPlan | null> {
  const active = await sidecarFetch<ActiveHarnessSnapshot | null>(
    `/api/v1/agent/harness/active/${encodeURIComponent(threadId)}`,
  );
  const projection = active ? projectionFromSnapshot(active) : null;
  if (!projection?.resumable || projection.lifecycle !== "active") return null;
  return {
    plan_id: projection.planId,
    title: "",
    summary: "",
    todos: [],
    harnessResume: projection,
  };
}

/**
 * 从 sidecar 的持久 `llm_call_usage` 对照表回填用量环（重开桌面端后内存态
 * 已丢，从 SQLite 恢复）。仅当当前线程尚无用量态时填充，避免覆盖在途
 * streaming 的实时值。失败 / 无记录静默——用量环是装饰性信息。
 */
export async function hydrateThreadUsage(
  set: Set,
  get: Get,
  threadId: string,
  generation?: number,
): Promise<void> {
  if (get().contextUsageByThread[threadId]) return;
  try {
    const thread = get().threads.find((item) => item.id === threadId);
    const segmentQuery = thread?.usageSegmentId
      ? `?segment_id=${encodeURIComponent(thread.usageSegmentId)}`
      : "";
    const data = await sidecarFetch<ThreadUsageSnapshot | null>(
      `/api/v1/agent/usage/${encodeURIComponent(threadId)}${segmentQuery}`,
    );
    if (generation !== undefined && !isCurrentAccountScopeGeneration(generation)) {
      return;
    }
    if (!data) return;
    const usage = usageFromSnapshot(data, thread);
    if (
      usage.currentSegment.contextTokens <= 0 &&
      usage.currentSegment.cumulativeTokens <= 0 &&
      usage.lifetime.contextTokens <= 0 &&
      usage.lifetime.cumulativeTokens <= 0
    ) {
      return;
    }
    set((s) => {
      // 二次校验：拉取期间若已有实时值（用户已发消息），不覆盖。
      if (s.contextUsageByThread[threadId]) return {};
      return {
        contextUsageByThread: {
          ...s.contextUsageByThread,
          [threadId]: usage,
        },
      };
    });
  } catch (e) {
    logger.warn("hydrateThreadUsage failed:", e);
  }
}

export type ThreadActionsSlice = Pick<
  ChatState,
  | "loadConversations"
  | "refreshThreadList"
  | "createThread"
  | "forkThread"
  | "promoteSubagent"
  | "switchThread"
  | "setThreadMode"
  | "closeTab"
  | "deleteThread"
  | "renameThread"
  | "toggleThreadPin"
  | "loadMessages"
  | "loadEarlierMessages"
  | "loadMessagesAround"
  | "ensureThreadHydrated"
  | "releaseThreadHistory"
>;

export function toThread(row: ThreadInfo): Thread {
  const cacheRow = row as ThreadInfo & {
    history_trim_fingerprint?: string;
    structure_fingerprint?: string;
    scope_fingerprint?: string;
    model_config_fingerprint?: string;
    cache_boundary_pending?: string | null;
  };
  let cacheBoundaryPending: PendingCacheBoundary | null = null;
  if (cacheRow.cache_boundary_pending) {
    try {
      const parsed = JSON.parse(cacheRow.cache_boundary_pending) as PendingCacheBoundary;
      if (parsed && typeof parsed.reason === "string" && Number(parsed.baseCacheEpoch) >= 1) {
        cacheBoundaryPending = parsed;
      }
    } catch {
      logger.warn(`忽略损坏的 cache boundary thread=${row.id}`);
    }
  }
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    cacheEpoch: Math.max(1, Number(row.cache_epoch) || 1),
    historyTrimFingerprint: cacheRow.history_trim_fingerprint || "",
    structureFingerprint: cacheRow.structure_fingerprint || "",
    scopeFingerprint: cacheRow.scope_fingerprint || "",
    modelConfigFingerprint: cacheRow.model_config_fingerprint || "",
    cacheBoundaryPending,
    isPinned: row.is_pinned,
    msgCount: row.msg_count,
    workspaceUuid: row.workspace_uuid,
    usageSegmentId: row.usage_segment_id,
    modeSignature: row.mode_signature,
    // 只在已归档时带上，未归档的对话形状与旧版一致（现有按 toEqual 比对的用例不受影响）。
    ...(row.archived_at != null ? { archivedAt: row.archived_at } : {}),
    forkedFrom: row.forked_from
      ? {
          threadId: row.forked_from.thread_id,
          anchorTurnId: row.forked_from.anchor_turn_id,
          forkedAt: row.forked_from.forked_at,
          ...(row.forked_from.subagent_thread_id
            ? { subagentThreadId: row.forked_from.subagent_thread_id }
            : {}),
        }
      : null,
  };
}

/** 把会话 id 追加进顶部标签列表（已存在则保持原序，不重复）。 */
export function withOpenTab(openTabIds: string[], id: string): string[] {
  return openTabIds.includes(id) ? openTabIds : [...openTabIds, id];
}

export function reorderIds(
  ids: string[],
  draggedId: string,
  targetId: string,
  placement: TabReorderPlacement,
): string[] {
  const from = ids.indexOf(draggedId);
  const to = ids.indexOf(targetId);
  if (from < 0 || to < 0 || from === to) return ids;
  const next = ids.slice();
  const [moved] = next.splice(from, 1);
  const targetIndex = next.indexOf(targetId);
  if (targetIndex < 0) return ids;
  next.splice(placement === "after" ? targetIndex + 1 : targetIndex, 0, moved);
  return next;
}
