/**
 * 设置 › 外部任务来源的纯函数：工具状态标签、来源归属、时间文案。
 * 只按目录条目和宿主状态推导，不写任何平台名分支。
 */
import type {
  CliAuthState,
  CliAuthStatus,
  CliCatalogView,
  CliToolEntry,
  ExtSourceStatus,
} from "../../../../generated/commands";
import type { StatusTagTone } from "../../../../shared/ui/StatusTag";

/** settings 命名空间下本页的文案前缀。 */
export const EXT_I18N = "extSource";
export const EXT_TEST_ID = {
  page: "ext-sources-page",
  tool: "ext-tool-card",
  source: "ext-source-row",
  boundaryLink: "ext-sources-boundary-link",
} as const;

/** 「派任务进来」设置页（接收方式、白名单都在那里）。 */
export const INTAKE_RULES_TAB = "connect.intake";

export const CATALOG_KIND_REMOTE_MCP = "remote_mcp";
export const LOGIN_KIND = { DEVICE_CODE: "device_code", TERMINAL: "terminal" } as const;

/** 界面上的工具状态：宿主 `CliAuthState` 加上前端自己知道的几种。 */
export type ToolState =
  | CliAuthState
  | "not_connected"
  | "installing"
  | "login_failed"
  | "connect_failed";

const TOOL_STATE_TONE: Record<ToolState, StatusTagTone> = {
  logged_in: "ok",
  logged_out: "off",
  not_installed: "off",
  not_connected: "off",
  needs_relogin: "bad",
  unsupported_version: "bad",
  logging_in: "run",
  installing: "run",
  login_failed: "bad",
  connect_failed: "bad",
  unknown: "wait",
};

export function toolStateTone(state: ToolState): StatusTagTone {
  return TOOL_STATE_TONE[state];
}

export function isRemote(view: Pick<CliCatalogView, "kind">): boolean {
  return view.kind === CATALOG_KIND_REMOTE_MCP;
}

/** 前端本地标记：正在安装 / 终端登录窗口关了仍未登录。 */
export interface LocalToolFlags {
  installing?: boolean;
  loginFailed?: boolean;
}

export function toolStateOf(
  view: CliCatalogView,
  auth: CliAuthStatus | undefined,
  flags: LocalToolFlags = {},
): ToolState {
  if (flags.installing) return "installing";
  const state: CliAuthState = auth?.state ?? (view.registeredName ? "unknown" : "not_installed");
  if (isRemote(view)) {
    if (state === "logged_in" || state === "logging_in") return state;
    if (flags.loginFailed) return "connect_failed";
    return state === "unknown" ? "unknown" : "not_connected";
  }
  if (flags.loginFailed && state === "logged_out") return "login_failed";
  return state;
}

/** 来源能不能开：工具要已登录（版本不支持时保留开关状态，但不让改）。 */
export function toolReady(state: ToolState): boolean {
  return state === "logged_in" || state === "needs_relogin";
}

/** 工具没就绪时来源副行的提示键尾段。 */
export function sourceBlockedKey(view: CliCatalogView, state: ToolState): string | null {
  if (toolReady(state) || state === "unsupported_version") return null;
  if (isRemote(view)) return "needConnect";
  if (state === "not_installed" || state === "installing") return "needInstall";
  return "needLogin";
}

/** 能登录的状态（按钮显示「登录 / 重新登录 / 连接」）。 */
export function canLogin(state: ToolState): boolean {
  return (
    state === "logged_out" ||
    state === "needs_relogin" ||
    state === "login_failed" ||
    state === "not_connected" ||
    state === "connect_failed"
  );
}

/** 已登记的 CLI 条目（工具开关用它的 `enabled`）。 */
export function registeredEntry(
  view: CliCatalogView,
  tools: readonly CliToolEntry[],
): CliToolEntry | null {
  if (!view.registeredName) return null;
  return tools.find((tool) => tool.name === view.registeredName) ?? null;
}

/** 来源按工具分组；工具不在目录里的来源丢掉（宿主比前端新时不露出孤儿行）。 */
export function sourcesOf(
  view: CliCatalogView,
  sources: readonly ExtSourceStatus[],
): ExtSourceStatus[] {
  return sources.filter((source) => source.catalogId === view.id);
}

/** 来源状态标签：暂停 / 停拉 / 出错 / 关闭；正常时没有标签。 */
export type SourceTag = "pausedAuth" | "pausedVersion" | "failing" | "off";

const SOURCE_TAG_TONE: Record<SourceTag, "warning" | "neutral" | "danger"> = {
  pausedAuth: "warning",
  pausedVersion: "neutral",
  failing: "danger",
  off: "neutral",
};

export function sourceTagOf(source: ExtSourceStatus, toolState: ToolState): SourceTag | null {
  if (!source.enabled) return "off";
  if (toolState === "unsupported_version") return "pausedVersion";
  if (source.pausedAuth) return "pausedAuth";
  if (source.lastErrorCode) return "failing";
  return null;
}

export function sourceTagTone(tag: SourceTag): "warning" | "neutral" | "danger" {
  return SOURCE_TAG_TONE[tag];
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** 相对时间（「2 分钟前」「4 分钟后」），按 locale 用 `Intl.RelativeTimeFormat`。 */
export function relativeTime(at: number, locale: string, now = Date.now()): string {
  const diff = at - now;
  const abs = Math.abs(diff);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (abs < HOUR_MS) return format.format(Math.round(diff / MINUTE_MS), "minute");
  if (abs < DAY_MS) return format.format(Math.round(diff / HOUR_MS), "hour");
  return format.format(Math.round(diff / DAY_MS), "day");
}

/** 「0:42」式的已用时间 / 剩余时间。 */
export function clockText(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}
