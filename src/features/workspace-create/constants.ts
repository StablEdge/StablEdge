import type { WorkspaceReconcileAction } from "../../generated/commands";

/**
 * 新建项目弹窗的两种提交结果（设计稿 §2）：`create` 只登记项目；`startChat` 登记后新建一条
 * 绑定它的对话并切过去。弹窗、`useProjectCreation` 与重绑定确认框之间都传这个值。
 */
export const PROJECT_CREATE_MODE = {
  CREATE: "create",
  START_CHAT: "startChat",
} as const;
export type ProjectCreateMode = (typeof PROJECT_CREATE_MODE)[keyof typeof PROJECT_CREATE_MODE];

/** 只创建后的轻提示（共用 UndoToast）：根节点 testid 与「新建对话」动作的 key。 */
export const PROJECT_CREATED_TOAST_TEST_ID = "project-created-toast";
export const PROJECT_CREATED_NEW_CHAT_ACTION = "newChat";

/**
 * reconcile dry-run 里表示「这个目录已经是项目」的动作：一个项目认领（幂等刷新）或多个项目
 * 同时认领（冲突）。两种都报「这个文件夹已经是项目「x」」，不再静默套用。
 */
export const EXISTING_PROJECT_ACTIONS: readonly WorkspaceReconcileAction[] = [
  "conflict",
  "idempotent_refresh",
];

/** dry-run 认出「这个目录是搬走的旧项目」（`.sd` 同 uuid、路径不同）：确认框改问「恢复之前的项目」。 */
export const RECONCILE_MOVE_ACTION: WorkspaceReconcileAction = "move";

/** 重绑定确认框里已有项目名的连接符与缺省占位。 */
export const RECONCILE_NAME_SEPARATOR = "、";
export const RECONCILE_NAME_PLACEHOLDER = "—";
