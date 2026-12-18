/** 工作区搜索调度常量。 */
export { default as SEARCHABLE_SEG_TYPES } from "../../../src-tauri/src/commands/storage/searchable_segments.json";

export const WORKSPACE_SEARCH_ATTR = "data-chat-pane" as const;

export type SearchTarget =
  | { kind: "conversation-find"; threadId: string }
  | { kind: "file-search"; workspaceUuid: string | null }
  | { kind: "editor-native" }
  | { kind: "global-conversations" }
  | { kind: "none" };
