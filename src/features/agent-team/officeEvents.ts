/**
 * 读负责人团队工具的结果：`team_wait` 交回的事件（成员交付、用户中途发言）与预算提醒，`team_task` 的验收。
 *
 * 这些结果随负责人这一轮持久化在普通的 tool_call 片段里，群聊据此还原打勾、验收与中途发言。
 */
import type { RenderTurn } from "../../entities/chat/renderTypes";
import {
  MEMBER_ACTION_STEER,
  OFFICE_EVENT,
  TEAM_MEMBER_TOOL,
  TEAM_TASK_TOOL,
  TEAM_WAIT_TOOL,
} from "./constants";

type ToolCall = RenderTurn["toolCalls"][number];
type Json = Record<string, unknown>;

export interface WaitEvent {
  type: string;
  member: string;
  workerId: string;
  ticked: boolean;
  text: string;
  files: string[];
}

/** 成员交付时打没打勾、列了哪些文件。 */
export interface Delivery {
  ticked: boolean;
  files: string[];
}

function parse(text: string | undefined): Json | null {
  if (!text) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : null;
  } catch {
    return null;
  }
}

const str = (value: unknown) => (typeof value === "string" ? value : "");

/** 一次 `team_wait` 交回的事件；还没返回或不是 `team_wait` 时为空。 */
export function waitEvents(call: Pick<ToolCall, "toolName" | "output">): WaitEvent[] {
  if (call.toolName !== TEAM_WAIT_TOOL) return [];
  const events = parse(call.output)?.events;
  if (!Array.isArray(events)) return [];
  return events.flatMap((event: unknown) => {
    if (!event || typeof event !== "object") return [];
    const item = event as Json;
    return [
      {
        type: str(item.type),
        member: str(item.member),
        workerId: str(item.worker_id),
        ticked: item.ticked === true,
        text: str(item.text),
        files: Array.isArray(item.files) ? item.files.map(str).filter(Boolean) : [],
      },
    ];
  });
}

/** 这次 `team_wait` 返回时这一轮已经超了团队预算；没超或不是 `team_wait` 时为 `null`。 */
export function budgetOf(
  call: Pick<ToolCall, "toolName" | "output">,
): { spent: number; limit: number } | null {
  if (call.toolName !== TEAM_WAIT_TOOL) return null;
  const budget = parse(call.output)?.budget;
  if (!budget || typeof budget !== "object") return null;
  const { spent, limit } = budget as Json;
  return typeof spent === "number" && typeof limit === "number" ? { spent, limit } : null;
}

function allCalls(turns: RenderTurn[]): ToolCall[] {
  return turns.flatMap((turn) =>
    turn.parts.flatMap((part) => (part.type === "tool_call" ? part.toolCalls : [])),
  );
}

/** 成员的交付，按 worker id（即派活那次调用的 id）。 */
export function deliveriesByWorker(turns: RenderTurn[]): Map<string, Delivery> {
  const deliveries = new Map<string, Delivery>();
  for (const event of allCalls(turns).flatMap(waitEvents)) {
    if (event.type === OFFICE_EVENT.DELIVERED && event.workerId) {
      deliveries.set(event.workerId, { ticked: event.ticked, files: event.files });
    }
  }
  return deliveries;
}

/** 负责人每次派活（不含补充要求）派到的卡片 → 那几次执行的 worker id（即派活调用的 id），按先后。 */
export function workersByCard(turns: RenderTurn[]): Map<string, string[]> {
  const cards = new Map<string, string[]>();
  for (const call of allCalls(turns)) {
    if (call.toolName !== TEAM_MEMBER_TOOL) continue;
    const output = parse(call.output);
    const taskId = str(output?.task_id);
    if (output?.ok !== true || !taskId) continue;
    if (str(parse(call.input)?.action) === MEMBER_ACTION_STEER) continue;
    cards.set(taskId, [...(cards.get(taskId) ?? []), call.toolCallId]);
  }
  return cards;
}

/** 已经交到负责人手里的中途发言，按先后。 */
export function relayedTexts(turns: RenderTurn[]): string[] {
  return allCalls(turns)
    .flatMap(waitEvents)
    .filter((event) => event.type === OFFICE_EVENT.USER_MESSAGE)
    .map((event) => event.text);
}

/** 负责人验收或打回卡片；失败的调用、`list`、还没返回时为 `null`。 */
export function verdictOf(
  call: Pick<ToolCall, "toolName" | "input" | "output">,
): { accepted: boolean; title: string; reason: string } | null {
  if (call.toolName !== TEAM_TASK_TOOL) return null;
  const input = parse(call.input);
  const output = parse(call.output);
  const action = str(input?.action);
  if (!output?.ok || (action !== "accept" && action !== "reject")) return null;
  return {
    accepted: action === "accept",
    title: str(output.title),
    reason: str(input?.reason).trim(),
  };
}
