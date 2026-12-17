/**
 * 随 Agent 请求上报的 head 键素材（方案 §4.1）：当前待办清单与打开的文件。
 *
 * 只传原始数据：是否在当前项目内、相对路径、取前几个、只发变化，都由 sidecar 判断。
 * `recent_edits` 由宿主按写盘记录注入，不在这里。
 */
import type { ChatSegment } from "../../entities/chat/types";
import type { TodoItem } from "../../entities/chat/planTypes";
import type { OpenFileRequest, TodoSnapshotRequest } from "../../generated/commands";
import { useEditorStore } from "../editorStore";
import { isFileTab } from "../editorTabs";

/** sidecar 只写前 5 个项目内文件，多传一些给项目外的标签留余量。 */
const OPEN_FILES_REPORT_MAX = 32;

/** 对话里最近一次 `todo_update` 的清单；从没写过待办时为空。 */
export function latestTodos(segments: readonly ChatSegment[]): TodoSnapshotRequest[] {
  let latest: ChatSegment | undefined;
  for (const segment of segments) {
    if (segment.segType !== "todo_list" || !Array.isArray(segment.metadata?.todos)) continue;
    if (!latest || segment.seqNo > latest.seqNo) latest = segment;
  }
  const todos = (latest?.metadata?.todos ?? []) as TodoItem[];
  return todos.map((todo) => ({ content: String(todo.content ?? ""), status: todo.status }));
}

/**
 * 本次历史里最后一轮助手回复的 turn id。宿主据此判断上一轮的中断记录还该不该下发：
 * 重新生成、改写重发都不会把被中断的那一轮带进历史。
 */
export function historyTailTurnId(segments: readonly ChatSegment[]): string | undefined {
  let tail: ChatSegment | undefined;
  for (const segment of segments) {
    if (segment.role !== "assistant" && segment.role !== "tool") continue;
    if (!tail || segment.seqNo > tail.seqNo) tail = segment;
  }
  return tail?.turnId;
}

/** 编辑器里打开的文件标签，按标签顺序；当前激活的标记为焦点。 */
export function openFilesForSend(): OpenFileRequest[] {
  const { tabs, activeKey } = useEditorStore.getState();
  return tabs
    .filter(isFileTab)
    .slice(0, OPEN_FILES_REPORT_MAX)
    .map((tab) => ({ path: tab.path, focused: tab.path === activeKey }));
}
