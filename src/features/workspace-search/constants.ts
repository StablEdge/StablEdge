/** 工作区搜索调度常量。 */
export const SEARCHABLE_SEG_TYPES = ["user", "assistant_final"] as const;

export const WORKSPACE_SEARCH_ATTR = "data-chat-pane" as const;

export type SearchTarget =
  | { kind: "conversation-find"; threadId: string }
  | { kind: "file-search"; workspaceUuid: string | null }
  | { kind: "editor-native" }
  | { kind: "global-conversations" }
  | { kind: "none" };
