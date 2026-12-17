/**
 * 助手轮「执行过程」大折叠的切分规则（纯函数）。
 *
 * 一轮回答的典型形态是「开头正文 → 一串思考 / 探索 / 工具调用 / 过程中的说明 → 结尾正文」。
 * 流式结束后，把从第一个工具调用到最后一个工具调用之间的过程（连同紧贴两端的思考）收进
 * 一个折叠，开头与结尾的正文照常展示。折叠默认收起且不挂载内容，长对话的渲染压力因此
 * 只剩正文。
 *
 * 需要用户看见或操作的卡片（计划、清单、提问、待审批、子代理、生成的图片等）不进折叠：
 * 它们原地保留，把过程切成前后两段各自折叠。
 */
import type { RenderTurn } from "../../../entities/chat/renderTypes";
import {
  isImageGenerationToolCall,
  isScreenshotToolCall,
} from "../../../components/Chat/chatCards/toolImages";
import { TOOL_NAME_TODO_WRITE } from "../../../components/Chat/constants";
import { THINKING_REDACTED_PART_TYPE } from "../../../entities/chat/thinkingBlocks";
import { approvedMcpInstallOf } from "../../abilities/install-approval";

export type TurnPart = RenderTurn["parts"][number];

export type TurnSegment =
  | { kind: "parts"; parts: TurnPart[] }
  | { kind: "fold"; parts: TurnPart[]; toolCount: number; thinkingCount: number };

type ToolCallPart = Extract<TurnPart, { type: "tool_call" }>;

/**
 * 产物是给用户看的图片（生成图、截图）：折起来就没人看得到，留在正文里。
 * `artifact_report` 登记的图片另有专门的 part（见 `artifact-image`），本就不进折叠。
 */
export function isDeliverableCall(call: ToolCallPart["toolCalls"][number]): boolean {
  return (
    isImageGenerationToolCall(call.toolName) || isScreenshotToolCall(call.toolName, call.input)
  );
}

function isFoldToolPart(part: TurnPart): part is ToolCallPart {
  return part.type === "tool_call" && !part.toolCalls.some(isDeliverableCall);
}

/** 思考类 part：明文思考与「思考已隐藏」占位，紧贴工具调用时一起归入过程。 */
function isThinkingPart(part: TurnPart): boolean {
  return part.type === "thinking" || part.type === THINKING_REDACTED_PART_TYPE;
}

function isFoldablePart(part: TurnPart): boolean {
  switch (part.type) {
    case "thinking":
    case THINKING_REDACTED_PART_TYPE:
    case "output":
      return true;
    case "tool_call":
      return isFoldToolPart(part);
    case "tool_permission":
      // 批准了的安装 MCP 卡下面还有「信任并启用」，和待审批卡一样留在原处。
      return (
        part.status !== "pending" && !approvedMcpInstallOf(part.status, part.kind, part.toolInput)
      );
    default:
      return false;
  }
}

/** 折叠标题里的工具调用数：不计 todo_write（它由独立的任务卡承载，本就不显示）。 */
export function countFoldToolCalls(parts: readonly TurnPart[]): number {
  let count = 0;
  for (const part of parts) {
    if (part.type !== "tool_call") continue;
    count += part.toolCalls.filter((call) => call.toolName !== TOOL_NAME_TODO_WRITE).length;
  }
  return count;
}

/** 折叠标题里的推理段数：相邻的思考已在 `buildRenderTurns` 里合成一个 part，这里按 part 计。 */
export function countFoldThinking(parts: readonly TurnPart[]): number {
  return parts.filter((part) => part.type === "thinking" && part.content.trim()).length;
}

function pushParts(segments: TurnSegment[], parts: TurnPart[]) {
  if (parts.length === 0) return;
  const last = segments[segments.length - 1];
  if (last?.kind === "parts") last.parts.push(...parts);
  else segments.push({ kind: "parts", parts: [...parts] });
}

function pushRun(segments: TurnSegment[], run: TurnPart[]) {
  const toolCount = countFoldToolCalls(run);
  if (toolCount > 0) {
    segments.push({ kind: "fold", parts: run, toolCount, thinkingCount: countFoldThinking(run) });
  } else pushParts(segments, run);
}

/** 把一轮的 parts 切成「照常展示」与「折叠」交替的段；没有可折叠的工具调用时原样一段。 */
export function buildTurnSegments(parts: readonly TurnPart[]): TurnSegment[] {
  let start = parts.findIndex(isFoldToolPart);
  if (start < 0) return [{ kind: "parts", parts: [...parts] }];
  let end = parts.length - 1;
  while (end > start && !isFoldToolPart(parts[end])) end -= 1;
  // 紧贴首尾工具调用的思考属于过程；再往外的正文是开头 / 结尾，留在外面。
  while (start > 0 && isThinkingPart(parts[start - 1])) start -= 1;
  while (end + 1 < parts.length && isThinkingPart(parts[end + 1])) end += 1;

  const segments: TurnSegment[] = [];
  pushParts(segments, parts.slice(0, start));
  let run: TurnPart[] = [];
  for (let i = start; i <= end; i += 1) {
    const part = parts[i];
    if (isFoldablePart(part)) {
      run.push(part);
      continue;
    }
    pushRun(segments, run);
    run = [];
    pushParts(segments, [part]);
  }
  pushRun(segments, run);
  pushParts(segments, parts.slice(end + 1));
  return segments;
}

export function hasFoldSegment(segments: readonly TurnSegment[]): boolean {
  return segments.some((segment) => segment.kind === "fold");
}
