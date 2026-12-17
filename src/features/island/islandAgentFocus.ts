/**
 * 判断胶囊这次失焦是不是 Agent 自己的动作抢走的（V13-3）。
 *
 * 岛对话流式中，Agent 调用会把别的窗口拉到前台的工具（浏览器、电脑控制插件的键鼠 / 窗口操作）
 * 时，原生焦点会离开胶囊——这不是用户点了外面，收起只会让用户看不到 Agent 在干什么。
 *
 * 依据只取聊天 store 里已有的工具段，不另开事件通道：
 * - 本轮流式中、还没有结果段的抢焦点工具 → 正在运行；
 * - 结果段落下不到 [`AGENT_FOCUS_STEAL_WINDOW_MS`] 的抢焦点工具 → 刚结束，被拉起的窗口
 *   可能比工具返回晚一点拿到前台。
 * 没有结果段、流也已经结束（取消 / 断流）的调用不算，否则会永久挡住收起。
 */
import { resolveToolIdentity } from "../../entities/chat/deferredTool";
import type { ChatSegment } from "../../entities/chat/segmentTypes";
import type { ThreadStreamRuntime } from "../../stores/chatState";

/** 抢焦点工具结束后这段时间内的失焦仍算 Agent 引起。 */
export const AGENT_FOCUS_STEAL_WINDOW_MS = 1500;

/** 整个工具都可能把窗口拉到前台。`take_screenshot` 只读屏幕，不在此列。 */
export const AGENT_FOCUS_STEALING_TOOLS: ReadonlySet<string> = new Set(["browser"]);

export const PLUGIN_WORKER_TOOL_NAME = "plugin_worker";
/** 电脑控制插件（`plugin/com.stabledge.pc-control`）的方法名前缀。 */
export const PC_CONTROL_METHOD_PREFIX = "pc.";
/**
 * 电脑控制里会激活别的窗口 / 往前台发键鼠的方法。截屏、读控件树、读剪贴板这类只读方法
 * 不动焦点，期间的失焦仍是用户自己切走的。
 */
export const PC_CONTROL_FOCUS_STEALING_METHODS: ReadonlySet<string> = new Set([
  "pc.batch",
  "pc.click",
  "pc.drag",
  "pc.focus",
  "pc.hotkey",
  "pc.key",
  "pc.mouse_button",
  "pc.move",
  "pc.scroll",
  "pc.type",
  "pc.ui_action",
  "pc.window_state",
]);

const SEG_TYPE_TOOL_CALL = "tool_call";
const SEG_TYPE_TOOL_RESULT = "tool_result";
const ARG_METHOD = "method";

function parseMethod(input: string): string {
  try {
    const parsed: unknown = JSON.parse(input);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "";
    const method = (parsed as Record<string, unknown>)[ARG_METHOD];
    return typeof method === "string" ? method.trim() : "";
  } catch {
    return "";
  }
}

/** 工具调用（名字 + 参数 JSON 文本，延迟调用先解包）会不会把别的窗口拉到前台。 */
export function isFocusStealingToolCall(toolName: string, input: string): boolean {
  const identity = resolveToolIdentity(toolName, input);
  if (AGENT_FOCUS_STEALING_TOOLS.has(identity.toolName)) return true;
  if (identity.toolName !== PLUGIN_WORKER_TOOL_NAME) return false;
  const method = parseMethod(identity.input);
  return (
    method.startsWith(PC_CONTROL_METHOD_PREFIX) && PC_CONTROL_FOCUS_STEALING_METHODS.has(method)
  );
}

export interface AgentFocusInput {
  segments: readonly ChatSegment[];
  /** 该对话在途的流；不在流式时为 undefined。 */
  streaming: ThreadStreamRuntime | undefined;
  now: number;
}

/** 此刻的失焦是否应归因于 Agent 的抢焦点工具。 */
export function isAgentHoldingFocus({ segments, streaming, now }: AgentFocusInput): boolean {
  const resultAt = new Map<string, number>();
  for (const seg of segments) {
    if (seg.segType === SEG_TYPE_TOOL_RESULT && seg.toolCallId) {
      resultAt.set(seg.toolCallId, seg.createdAt);
    }
  }
  return segments.some((seg) => {
    if (seg.segType !== SEG_TYPE_TOOL_CALL || !seg.toolCallId) return false;
    if (!isFocusStealingToolCall(seg.toolName ?? "", seg.content)) return false;
    const endedAt = resultAt.get(seg.toolCallId);
    if (endedAt === undefined) return streaming?.turnId === seg.turnId;
    return now - endedAt < AGENT_FOCUS_STEAL_WINDOW_MS;
  });
}
