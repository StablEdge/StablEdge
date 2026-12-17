export const TEAM_SUBPAGE = {
  CONVERSATIONS: "conversations",
  TEAMS: "teams",
  ROLES: "roles",
} as const;

export const TEAM_SUBPAGES = [TEAM_SUBPAGE.CONVERSATIONS, TEAM_SUBPAGE.TEAMS, TEAM_SUBPAGE.ROLES];

export const ROLE_CAPABILITY = {
  READONLY: "readonly",
  OPERABLE: "operable",
} as const;

export const MEMBER_STATE = {
  WORKING: "working",
  IDLE: "idle",
  DISMISSED: "dismissed",
} as const;

export const LEAD_SPEAKER = "lead";
export const MENTION_PREFIX = "@";
export const USER_SPEAKER = "user";
/** 群聊里的分界线（如换项目），不是谁说的话。 */
export const NOTICE_SPEAKER = "notice";

/** 办公室对话的隐藏 thread 前缀；不能用 `subagent-`，那是只读的子代理线程。 */
export const OFFICE_THREAD_PREFIX = "office";
/** 成员的 `worker_*` 事件里 `instance_id` 的前缀，后面是角色 id（sidecar `MEMBER_INSTANCE_PREFIX`）。 */
export const MEMBER_INSTANCE_PREFIX = "team:";
/** 成员隐藏线程里一次执行的 turn id 是 `<线程>-<worker id>-run`（`streamSubagent.ts`）。 */
export const MEMBER_RUN_TURN_SUFFIX = "-run";
/** 负责人派活的工具名（sidecar `TEAM_MEMBER_TOOL_NAME`）。 */
export const TEAM_MEMBER_TOOL = "team_member";
/** 负责人等成员交回、验收卡片的工具名（sidecar `TEAM_WAIT_TOOL_NAME` / `TEAM_TASK_TOOL_NAME`）。 */
export const TEAM_WAIT_TOOL = "team_wait";
export const TEAM_TASK_TOOL = "team_task";
/** 画成派活 / 交回 / 验收消息的团队工具，不在负责人的发言里显示成工具块。 */
export const TEAM_FEED_TOOLS: ReadonlySet<string> = new Set([
  TEAM_MEMBER_TOOL,
  TEAM_WAIT_TOOL,
  TEAM_TASK_TOOL,
]);
/** `team_member` 给正在干活的成员补充要求（sidecar `MEMBER_ACTION_STEER`）。 */
export const MEMBER_ACTION_STEER = "steer";
/** `team_wait` 交回的事件类型（sidecar `EVENT_*`），界面只用到这两种。 */
export const OFFICE_EVENT = { DELIVERED: "delivered", USER_MESSAGE: "user_message" } as const;

/** 办公室中间区：工位场景或任务看板。 */
export const OFFICE_VIEW = { DESKS: "desks", BOARD: "board" } as const;
/** 看板三栏；卡片状态到栏的归属见 `officeBoard.columnOf`。 */
export const BOARD_COLUMN = { TODO: "todo", REVIEW: "review", ACCEPTED: "accepted" } as const;
export const BOARD_COLUMNS = [BOARD_COLUMN.TODO, BOARD_COLUMN.REVIEW, BOARD_COLUMN.ACCEPTED];
/** 这一轮还在跑时刷新卡片的间隔。 */
export const OFFICE_TASK_POLL_MS = 2000;

/**
 * 角色编辑器里工具的分组与顺序；可选范围以宿主 `team_policy` 为准，没归组的落到「其他」。
 * 组名翻译键：`agentTeam.toolGroup.<key>`。
 */
export const ROLE_TOOL_GROUPS: ReadonlyArray<{ key: string; tools: readonly string[] }> = [
  { key: "files", tools: ["text_file", "terminal", "office", "pdf_read"] },
  { key: "web", tools: ["web_search", "fetch_page", "browser", "take_screenshot"] },
  { key: "image", tools: ["analyze_image", "creative_image"] },
  {
    key: "other",
    tools: [
      "calculator",
      "skill",
      "skill_install",
      "secret_env",
      "artifact_report",
      "rule_proposal",
    ],
  },
];
export const ROLE_TOOL_OTHER_GROUP = "other";
/** 只读角色勾上后只拿到读取类动作的工具（sidecar `READONLY_ACTIONS`），在编辑器里标「只读」。 */
export const ROLE_TOOLS_READONLY_SUBSET: ReadonlySet<string> = new Set(["text_file", "office"]);
/** 成员始终带着、不用勾选的工具。 */
export const MEMBER_FIXED_TOOLS = [
  "role_memory",
  "role_knowledge",
  "ask_lead",
  "submit_task",
] as const;

/** 只在团队页用到的宿主错误码（`src-tauri/src/team/codes.rs`），不进全局 `ERROR_CODE`。 */
export const TEAM_ROLE_MEMORY_NOT_FOUND = "TEAM_ROLE_MEMORY_NOT_FOUND";
export const TEAM_EXPERIENCE_NOT_FOUND = "TEAM_EXPERIENCE_NOT_FOUND";
export const TEAM_KNOWLEDGE_TOO_LARGE = "TEAM_KNOWLEDGE_TOO_LARGE";
export const TEAM_KNOWLEDGE_FULL = "TEAM_KNOWLEDGE_FULL";
export const TEAM_KNOWLEDGE_NOT_FOUND = "TEAM_KNOWLEDGE_NOT_FOUND";

/** 角色库与团队定义从宿主读进来的进度。 */
export const LIBRARY_STATUS = {
  IDLE: "idle",
  LOADING: "loading",
  READY: "ready",
  FAILED: "failed",
} as const;

/** 团队 token 预算：0 表示不限（新建团队的默认）；改成设上限时先填这个数，范围以宿主 `team_policy` 为准。 */
export const BUDGET_UNLIMITED = 0;
export const DEFAULT_BUDGET_TOKENS = 200_000;

export const TEAM_PANEL_CLASS = "rounded-xl border border-line bg-surface-elevated";
export const TEAM_CARD_CLASS =
  "relative flex flex-col overflow-hidden rounded-xl border border-line bg-surface-elevated text-left transition-colors hover:border-line-strong hover:bg-surface-hover";
export const TEAM_NEW_CARD_CLASS =
  "flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line text-fg-muted transition-colors hover:border-line-strong hover:bg-surface-hover hover:text-fg";
/** 按容器宽度换列：团队页会被放进宽窄不一的主区域，视口断点不可靠。 */
export const TEAM_CARD_GRID_CLASS =
  "grid grid-cols-1 gap-4 @xl:grid-cols-2 @4xl:grid-cols-3 @6xl:grid-cols-4";
export const TEAM_PRIMARY_BUTTON_CLASS =
  "inline-flex items-center justify-center gap-1.5 rounded-lg bg-brand-500 px-3 py-1.5 text-caption font-medium text-on-accent transition-colors hover:bg-brand-600 disabled:cursor-not-allowed disabled:opacity-50";
export const TEAM_SECONDARY_BUTTON_CLASS =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border border-line px-3 py-1.5 text-caption text-fg-secondary transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50";
export const TEAM_DANGER_BUTTON_CLASS =
  "inline-flex items-center justify-center gap-1.5 rounded-lg bg-danger px-3 py-1.5 text-caption font-medium text-on-accent transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";
export const TEAM_ICON_SIZE = 14;
export const TEAM_ORG_ICON_SIZE = 16;
export const TEAM_MICRO_ICON_SIZE = 12;
