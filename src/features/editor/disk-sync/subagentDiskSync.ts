/**
 * 子代理写盘工具结果 → 磁盘同步。
 *
 * `worker_tool_result` 帧只带工具名与输出，入参在先到的 `worker_tool_start`（子线程里的
 * tool_call 段）上：按 call_id 找回入参，写盘判断复用主对话流的 `isWorkspaceMutationTool`
 * / `extractMutationPath`。沙箱子代理写的是别的工作树，这里照样触发：磁盘同步先 stat，
 * 本工作区的文件没变就不会重载。
 */
import type { ChatSegment } from "../../../entities/chat/types";
import { subagentThreadId } from "../../../entities/chat/types";
import {
  extractMutationPath,
  isWorkspaceMutationTool,
} from "../../../stores/streamHandlers/fileRefresh";
import { DISK_SYNC_SOURCE } from "./constants";
import { notifyDiskChanged } from "./diskSync";

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 子代理工具结果是否写了盘；是则通知磁盘同步（路径未知时全量）。 */
export function notifySubagentToolResult(
  evt: Record<string, unknown>,
  segments: readonly ChatSegment[],
): void {
  const toolName = str(evt.tool);
  const callId = str(evt.call_id);
  if (!toolName) return;
  const call = callId
    ? segments.find((seg) => seg.segType === "tool_call" && seg.toolCallId === callId)
    : undefined;
  const input = call?.content ?? "";
  if (!isWorkspaceMutationTool(toolName, input)) return;
  const path = extractMutationPath(toolName, input);
  void notifyDiskChanged(path ? [path] : null, DISK_SYNC_SOURCE.SUBAGENT);
}

/**
 * 子代理工具结果所属的子线程 id；写盘工具结果顺带通知磁盘同步（入参取自同线程已有的
 * tool_call 段，所以要在追加结果段之前或之后调用都可以）。
 */
export function subagentToolResultThread(
  evt: Record<string, unknown>,
  ctx: { get: () => { segmentsByThread: Record<string, ChatSegment[]> } },
  workerId: string,
): string {
  const subTid = str(evt.instance_thread_id) || subagentThreadId(workerId);
  notifySubagentToolResult(evt, ctx.get().segmentsByThread[subTid] ?? []);
  return subTid;
}
