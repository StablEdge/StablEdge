/**
 * 消息窗口里的「过程条目」（docs/手机随行配对方案.md §6.13）：思考与工具调用，按时间穿插在正文之间，
 * 手机据此像桌面一样切「执行过程」大折叠与「探索」小折叠（桌面规则见 turn-fold/foldPlan.ts）。
 *
 * 切法沿用桌面 `buildRenderTurns`：相邻思考分片合成一段、隐藏工具与被子代理卡片取代的委派工具
 * 不出现；每次工具调用一条。待审批 / 提问等卡片手机走 needs，不在这里。
 */
import type { ChatSegment } from "../../entities/chat/types";
import type { RenderTurn } from "../../entities/chat/renderTypes";
import { buildRenderTurns } from "../../stores/renderTurns";
import { isExplorationToolPart } from "../../components/Chat/explorationToolPart";
import {
  buildReadSummary,
  extractJsonString,
  isFailedToolStatus,
} from "../../components/Chat/chatCards/ToolCallCards";
import {
  buildConversationSummary,
  getToolStatus,
  toolAction,
} from "../../components/Chat/chatCards/toolCallLabels";
import {
  isImageGenerationToolCall,
  isScreenshotToolCall,
} from "../../components/Chat/chatCards/toolImages";
import { TOOL_NAME_TODO_WRITE, TOOL_STATUS_RUNNING } from "../../components/Chat/constants";
import { toolLabel } from "../../entities/tool-label";
import { fileExploreKind } from "../chat/compact-tools/exploreGroup";
import { buildSearchSummary, searchDetailText } from "../chat/compact-tools/searchSummary";
import { currentWorkspaceRoot } from "../../stores/workspacePath";
import { tChat, tNs } from "../../i18n/t";

/** 工具条目标题（收起时那一行）的字数上限。 */
export const TOOL_TITLE_CHARS = 120;
/** 每轮最多发多少条工具，再多的合成一条 `more`。 */
export const TURN_TOOL_LIMIT = 60;

export type ProcessItem =
  | { id: string; is_user: false; text: ""; kind: "thinking"; chars: number; seq: number }
  | {
      id: string;
      is_user: false;
      text: "";
      kind: "tool";
      name: string;
      title: string;
      explore: boolean;
      status: "running" | "ok" | "failed";
      deliverable?: true;
      /** 仅 `name: "more"`：合并掉的调用数。 */
      count?: number;
      seq: number;
    };

type ToolItem = Extract<ProcessItem, { kind: "tool" }>;
type ToolCall = Extract<RenderTurn["parts"][number], { type: "tool_call" }>["toolCalls"][number];

const oneLine = (text: string) =>
  String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
const clipChars = (text: string, max: number) => {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
};

/** 收起时那一行：桌面的动作名（`action_name` > 工具显示名）+ 对象（文件、命令、检索词…）。 */
export function toolTitle(call: ToolCall): string {
  const { toolName, input } = call;
  const action = toolAction(input);
  const label =
    extractJsonString(input, "action_name") ||
    toolLabel((key) => tNs("common", key), toolName, action) ||
    tChat("tool.genericAction") ||
    toolName;
  const isRead =
    toolName === "read" ||
    (toolName === "text_file" && action === "read") ||
    (toolName === "office" && action === "read_content");
  // 搜索行与桌面紧凑行同一份摘要（搜索词 · 相对范围），不直出绝对路径。
  const isSearch = fileExploreKind(toolName, input) === "search";
  const detail = isRead
    ? buildReadSummary(input, call.output).label
    : isSearch
      ? searchDetailText(
          buildSearchSummary(input, extractJsonString, currentWorkspaceRoot()),
          tChat("tool.search.filesOnly"),
        )
      : toolName === "conversation"
        ? buildConversationSummary(input, call.output)
        : ["command", "query", "pattern", "url", "path", "skill_name", "title"]
            .map((key) => extractJsonString(input, key))
            .find(Boolean) || "";
  const line = oneLine(detail && detail !== label ? `${label} · ${detail}` : label);
  return clipChars(line, TOOL_TITLE_CHARS);
}

function toolItem(call: ToolCall, seq: number): ProcessItem {
  const status = getToolStatus(call.output, call.failed, false, call.executed);
  const deliverable =
    isImageGenerationToolCall(call.toolName) || isScreenshotToolCall(call.toolName, call.input);
  return {
    id: `tool:${call.toolCallId}`,
    is_user: false,
    text: "",
    kind: "tool",
    name: call.toolName,
    title: toolTitle(call),
    explore: isExplorationToolPart({ type: "tool_call", seqNo: seq, toolCalls: [call] }),
    status: isFailedToolStatus(status)
      ? "failed"
      : status === TOOL_STATUS_RUNNING
        ? "running"
        : "ok",
    ...(deliverable ? { deliverable: true as const } : {}),
    seq,
  };
}

function moreItem(id: string, count: number, seq: number): ProcessItem {
  return {
    id,
    is_user: false,
    text: "",
    kind: "tool",
    name: "more",
    title: `另有 ${count} 次工具调用`,
    explore: false,
    status: "ok",
    count,
    seq,
  };
}

/** 思考段 id：这段思考第一个分片的段 id（`message.thinking` 用它取全文）。 */
function thinkingIds(segments: readonly ChatSegment[]): Map<number, string> {
  const ids = new Map<number, string>();
  for (const segment of segments) {
    if (segment.segType === "thinking") ids.set(segment.seqNo, segment.id);
  }
  return ids;
}

/** 每轮的过程条目（按轮分组，轮内按时间）；工具超过 `TURN_TOOL_LIMIT` 的把较早的合成一条。 */
export function processTurns(segments: readonly ChatSegment[]): ProcessItem[][] {
  const ids = thinkingIds(segments);
  const turns: ProcessItem[][] = [];
  for (const turn of buildRenderTurns([...segments])) {
    if (turn.role !== "assistant") continue;
    const items: ProcessItem[] = [];
    for (const part of turn.parts) {
      if (part.type === "thinking") {
        const id = ids.get(part.seqNo);
        const chars = [...part.content.trim()].length;
        if (id && chars > 0) {
          items.push({ id, is_user: false, text: "", kind: "thinking", chars, seq: part.seqNo });
        }
      } else if (part.type === "tool_call") {
        for (const call of part.toolCalls) {
          if (call.toolName !== TOOL_NAME_TODO_WRITE) items.push(toolItem(call, part.seqNo));
        }
      }
    }
    const tools = items.filter((item): item is ToolItem => item.kind === "tool");
    if (tools.length > TURN_TOOL_LIMIT) {
      const cut = tools.length - (TURN_TOOL_LIMIT - 1);
      const dropped = new Set<ProcessItem>(tools.slice(0, cut));
      const first = items.findIndex((item) => dropped.has(item));
      const merged = moreItem(`more:${tools[0].id}`, cut, items[first].seq);
      const kept = items.filter((item) => !dropped.has(item));
      kept.splice(first, 0, merged);
      turns.push(kept);
    } else if (items.length > 0) {
      turns.push(items);
    }
  }
  return turns;
}

/** 某段思考的全文（`message.thinking` 拿思考条目的 id 来取）；不是思考段的开头返回 null。 */
export function thinkingRunText(segments: readonly ChatSegment[], id: string): string | null {
  const start = segments.findIndex((segment) => segment.id === id);
  if (start < 0 || segments[start].segType !== "thinking") return null;
  const seq = segments[start].seqNo;
  for (const turn of buildRenderTurns([...segments])) {
    const part = turn.parts.find((item) => item.type === "thinking" && item.seqNo === seq);
    if (part && part.type === "thinking") return part.content.trim();
  }
  return null;
}

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * 按预算挑过程条目：从最新一轮往前整轮放，放不下的轮只留一条 `more`（带调用数），让手机仍能显示
 * 「执行过程 · N 次工具调用」。`fromSeq` 之前的（正文窗口之外的）不要。
 */
export function fitProcess(turns: ProcessItem[][], fromSeq: number, budget: number): ProcessItem[] {
  const out: ProcessItem[][] = [];
  let used = 0;
  let full = true;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const items = turns[i].filter((item) => item.seq >= fromSeq);
    if (items.length === 0) continue;
    const size = bytes(items);
    if (full && used + size <= budget) {
      used += size;
      out.push(items);
      continue;
    }
    full = false;
    const count = items.reduce(
      (sum, item) => sum + (item.kind === "tool" ? (item.count ?? 1) : 0),
      0,
    );
    if (count === 0) continue;
    const merged = moreItem(`more:${items[0].id}`, count, items[0].seq);
    used += bytes(merged);
    if (used > budget) break;
    out.push([merged]);
  }
  return out.reverse().flat();
}
