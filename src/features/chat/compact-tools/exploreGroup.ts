/**
 * 紧凑行的分组规则（纯函数）：读文件与搜索文件属于同一类「勘阅」，相邻时合成一组，
 * 交替出现也不打散；其余紧凑工具仍按「同工具 + 同 action」分组。
 *
 * 组标题「读取 N 个文件」按去重后的文件路径计数（同一文件读两次只算 1 个，路径经
 * searchSummary.ts 的 pathKey 归一）；「搜索 M 次」按调用次数计数。
 */
import {
  TOOL_INPUT_FIELD_PATH,
  TOOL_NAME_GREP,
  TOOL_NAME_OFFICE,
  TOOL_NAME_OFFICE_READ,
  TOOL_NAME_READ,
  TOOL_NAME_TEXT_FILE,
} from "../../../components/Chat/constants";
import { extractJsonString } from "../../../components/Chat/chatCards/ToolCallCards";
import { toolAction } from "../../../components/Chat/chatCards/toolCallLabels";
import { OFFICE_READ_ACTIONS, TEXT_FILE_ACTION_READ, TEXT_FILE_ACTION_SEARCH } from "./constants";
import { pathKey } from "./searchSummary";

export type FileExploreKind = "read" | "search";

/** 读文件 / 搜索文件调用的类别；不属于这两类返回 null。 */
export function fileExploreKind(toolName: string, input: string): FileExploreKind | null {
  const action = toolAction(input);
  if (
    toolName === TOOL_NAME_READ ||
    toolName === TOOL_NAME_OFFICE_READ ||
    (toolName === TOOL_NAME_TEXT_FILE && action === TEXT_FILE_ACTION_READ) ||
    (toolName === TOOL_NAME_OFFICE && OFFICE_READ_ACTIONS.has(action))
  ) {
    return "read";
  }
  if (
    toolName === TOOL_NAME_GREP ||
    (toolName === TOOL_NAME_TEXT_FILE && action === TEXT_FILE_ACTION_SEARCH)
  ) {
    return "search";
  }
  return null;
}

/** 勘阅组的分组键（读、搜共用）。 */
export const FILE_EXPLORE_GROUP_KEY = "file-explore";
const GROUP_KEY_JOINER = ":";

/** 相邻紧凑调用分组键相同才并成一组。 */
export function compactGroupKey(toolName: string, input: string): string {
  if (fileExploreKind(toolName, input)) return FILE_EXPLORE_GROUP_KEY;
  return `${toolName}${GROUP_KEY_JOINER}${toolAction(input)}`;
}

/** reads：读过的不同文件数（入参里取不到路径的读调用各算一个）；searches：搜索调用次数。 */
export type FileExploreCounts = { reads: number; searches: number };

export function countFileExplore(
  calls: readonly { toolName: string; input: string }[],
): FileExploreCounts {
  const readPaths = new Set<string>();
  let pathlessReads = 0;
  let searches = 0;
  for (const call of calls) {
    const kind = fileExploreKind(call.toolName, call.input);
    if (kind === "search") searches += 1;
    if (kind !== "read") continue;
    const path = extractJsonString(call.input, TOOL_INPUT_FIELD_PATH);
    if (path) readPaths.add(pathKey(path));
    else pathlessReads += 1;
  }
  return { reads: readPaths.size + pathlessReads, searches };
}
