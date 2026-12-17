/**
 * 对话的 activity 摘要（docs/手机随行配对方案.md §6.7）：待办、终端、子代理、上下文用量。
 *
 * 只发状态，不发正文：不带终端输出、子代理过程与工具结果。数据源与桌面 UI 相同——
 * 待办是输入框上方进度条读的那张 `todo_list`，子代理是 `worker_group` + 后台轮询名单
 * （`BackgroundSubagentBar` 同一合并法），用量与输入框 `UsageRing` 同一算法，
 * 终端是 `terminal_list` 里 Agent 在该对话开的会话。
 */
import { useBackgroundSubagentStore } from "../background-subagents/backgroundSubagentStore";
import type { TodoItem } from "../../entities/chat/planTypes";
import type { ChatSegment } from "../../entities/chat/types";
import type { WorkerGroupData } from "../../entities/chat/workerTypes";
import type { TerminalSessionInfo } from "../../generated/commands";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { currentAccountScopeGeneration } from "../../platform/accountScope";
import { logger } from "../../platform/log";
import { useChatStore } from "../../stores/chatStore";
import { hydrateThreadUsage } from "../../stores/chatActions/threadActionSupport";
import { resolveThreadModelKey, useModelStore } from "../../stores/modelStore";
import { primaryContextTokens, resolveUsageModel } from "../chat/usage/contextUsageModel";

export const TODO_LIMIT = 50;
export const TODO_TEXT_LIMIT = 120;
export const TERMINAL_LIMIT = 10;
export const COMMAND_LIMIT = 200;
export const SUBAGENT_LIMIT = 10;
export const TASK_LIMIT = 120;

export type MobileTodo = { text: string; state: "pending" | "active" | "done" };
export type MobileTerminal = {
  id: string;
  command: string;
  running: boolean;
  status: TerminalSessionInfo["status"];
  exit_code: number | null;
  started_at: number;
};
export type MobileSubagent = { id: string; role: string; task: string; running: boolean };
/** 用量面板分角色明细的一行：`used` 当前上下文、`total` 本段累计。 */
export type MobileContextRole = {
  role: "agent" | "executor" | "compact" | "subagent";
  used: number;
  total: number;
};
export type MobileContext = { used: number; limit: number; roles?: MobileContextRole[] };
export type MobileActivity = {
  todos: MobileTodo[];
  terminals: MobileTerminal[];
  subagents: MobileSubagent[];
  context: MobileContext | null;
};

const cut = (text: string, limit: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
};

const TODO_STATE: Record<TodoItem["status"], MobileTodo["state"]> = {
  pending: "pending",
  in_progress: "active",
  completed: "done",
};

/** 最新一张待办清单；全部完成就不再显示（与桌面输入框上方的进度条一致）。 */
export function todosOf(segments: readonly ChatSegment[] | undefined): MobileTodo[] {
  let latest: ChatSegment | undefined;
  for (const segment of segments ?? []) {
    if (segment.segType === "todo_list" && (!latest || segment.seqNo > latest.seqNo)) {
      latest = segment;
    }
  }
  const todos = (latest?.metadata?.todos as TodoItem[] | undefined) ?? [];
  if (!todos.some((todo) => todo.status !== "completed")) return [];
  return todos.slice(0, TODO_LIMIT).map((todo) => ({
    text: cut(todo.content || todo.activeForm || "", TODO_TEXT_LIMIT),
    state: TODO_STATE[todo.status] ?? "pending",
  }));
}

/** Agent 在这个对话里开的终端：运行中的在前，其余按开启时间从新到旧。 */
export function terminalsOf(
  sessions: readonly TerminalSessionInfo[],
  threadId: string,
): MobileTerminal[] {
  return sessions
    .filter((session) => session.owner === "agent" && session.thread_id === threadId)
    .map((session) => ({
      id: session.shell_id,
      command: cut(session.command ?? "", COMMAND_LIMIT),
      running: session.status === "running",
      status: session.status,
      exit_code: session.exit_code ?? null,
      started_at: session.created_at_ms,
    }))
    .sort((a, b) => Number(b.running) - Number(a.running) || b.started_at - a.started_at)
    .slice(0, TERMINAL_LIMIT);
}

type PolledWorker = { worker_id: string; kind?: string; name: string; title: string };

/** 子代理：对话里的 worker_group 加后台轮询名单，按 worker_id 合并，运行中的在前。 */
export function subagentsOf(
  segments: readonly ChatSegment[] | undefined,
  polled: readonly PolledWorker[],
): MobileSubagent[] {
  const live = new Map(
    polled.filter((job) => (job.kind ?? "subagent") === "subagent").map((j) => [j.worker_id, j]),
  );
  const out = new Map<string, MobileSubagent>();
  for (const segment of segments ?? []) {
    if (segment.segType !== "worker_group") continue;
    const group = segment.metadata?.workerGroup as WorkerGroupData | undefined;
    const groupRole =
      typeof segment.metadata?.agentName === "string" ? segment.metadata.agentName : "";
    for (const worker of group?.workers ?? []) {
      const job = live.get(worker.id);
      out.set(worker.id, {
        id: worker.id,
        role: job?.name || groupRole,
        task: cut(worker.title || worker.task || "", TASK_LIMIT),
        running: Boolean(job) || worker.status === "running" || worker.status === "pending",
      });
    }
  }
  for (const job of live.values()) {
    if (!out.has(job.worker_id)) {
      out.set(job.worker_id, {
        id: job.worker_id,
        role: job.name,
        task: cut(job.title, TASK_LIMIT),
        running: true,
      });
    }
  }
  const all = [...out.values()];
  // 后出现的更新：先按运行中，再按出现顺序倒序。
  return all
    .map((item, index) => ({ item, index }))
    .sort((a, b) => Number(b.item.running) - Number(a.item.running) || b.index - a.index)
    .slice(0, SUBAGENT_LIMIT)
    .map(({ item }) => item);
}

/** 用量面板（ContextUsagePanel）有可读名的角色；其余（插件、harness_* 等）不发。 */
const PHONE_ROLE: Record<string, MobileContextRole["role"]> = {
  agent: "agent",
  "agent/executor": "executor",
  compact: "compact",
  subagent: "subagent",
};

type RoleUsage = Record<string, { contextTokens: number; cumulativeTokens: number }>;

/** 分角色明细，与 `useContextUsage().roles` 同一口径（Lite 不列 executor 与 harness_*）。 */
export function contextRoles(roleUsage: RoleUsage | undefined, lite: boolean): MobileContextRole[] {
  return Object.entries(roleUsage ?? {}).flatMap(([role, usage]) => {
    const mapped = PHONE_ROLE[role];
    if (!mapped || (lite && mapped === "executor")) return [];
    return [{ role: mapped, used: usage.contextTokens, total: usage.cumulativeTokens }];
  });
}

/**
 * 与输入框用量环（useContextUsage）同一口径（`contextUsageModel`）：分母跟随对话当前选择的模型。
 * 还没有用量记录时与桌面空状态一致：`used` 为 0、`limit` 按本对话选中的模型预估；
 * 连窗口大小也拿不到才为 null。
 */
export function contextOf(threadId: string): MobileContext | null {
  const usage = useChatStore.getState().contextUsageByThread?.[threadId];
  const current = usage?.currentSegment;
  const modelState = useModelStore.getState();
  const { contextWindow } = resolveUsageModel(
    modelState.models,
    resolveThreadModelKey(modelState, threadId),
    current,
  );
  // 手机按整数严格解码 used / limit：出小数整条 `conversation.delta` 会被丢掉，推之前一律取整。
  const limit = Math.floor(contextWindow);
  if (!current) return limit > 0 ? { used: 0, limit } : null;
  const rows = contextRoles(current.roleUsage, usage.modeSignature === "agent:lite");
  return {
    used: Math.floor(primaryContextTokens(usage)),
    limit,
    ...(rows.length > 0 ? { roles: rows } : {}),
  };
}

/**
 * 手机打开 / 订阅一个对话时补拉用量（桌面没打开过的对话内存里没有）：与桌面切到对话时同一条路
 * （`hydrateThreadUsage`）。不等结果，写进 store 后订阅会触发重推；已有用量时什么也不做。
 */
export function hydrateUsage(threadId: string): void {
  const usage = useChatStore.getState().contextUsageByThread;
  if (!threadId || !usage || usage[threadId]) return;
  hydrateThreadUsage(
    useChatStore.setState,
    useChatStore.getState,
    threadId,
    currentAccountScopeGeneration(),
  ).catch((error) => logger.debug("[mobile] usage hydrate failed", error));
}

// ── 终端名单：terminal_store 不自己轮询，桥在有手机在线时自己拉 ────────

let terminalSessions: TerminalSessionInfo[] = [];
let terminalKey = "";

/** 拉一次终端名单；有变化返回 true。 */
export async function refreshTerminals(): Promise<boolean> {
  const sessions = await invokeCmd(CMD.TERMINAL_LIST);
  const key = JSON.stringify(
    sessions.map((s: TerminalSessionInfo) => [s.shell_id, s.thread_id, s.status, s.exit_code]),
  );
  terminalSessions = sessions;
  if (key === terminalKey) return false;
  terminalKey = key;
  return true;
}

export function setTerminalsForTest(sessions: TerminalSessionInfo[]): void {
  terminalSessions = sessions;
  terminalKey = "";
}

export function activityOf(threadId: string, segments: readonly ChatSegment[] | undefined) {
  const polled = useBackgroundSubagentStore.getState().byThread[threadId]?.running ?? [];
  return {
    todos: todosOf(segments),
    terminals: terminalsOf(terminalSessions, threadId),
    subagents: subagentsOf(segments, polled),
    context: contextOf(threadId),
  } satisfies MobileActivity;
}
