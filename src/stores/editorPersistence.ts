/**
 * 编辑器状态的持久化辅助（与 `editorStore` 解耦的纯 IO/序列化层）。
 *
 * 全部经 Tauri UI 偏好命令读写（`UI_PREF_GET/SET`），不直接触盘。包含两类快照：
 *   - 文件树红/黄标记计数（error / warning），跨重启保留；
 *   - 编辑器会话（已打开标签 + 激活标签），重启后自动恢复。
 */
import { captureAccountScopeToken } from "../platform/accountScope";
import { invokeCmd, CommandError } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { logger } from "../platform/log";
import { tEditor } from "../i18n/t";
import {
  PREF_KEY_EDITOR_ERRORS,
  PREF_KEY_EDITOR_WARNINGS,
  EDITOR_ERRORS_PERSIST_DEBOUNCE_MS,
  PREF_KEY_EDITOR_SESSION,
  EDITOR_SESSION_PERSIST_DEBOUNCE_MS,
  PREF_KEY_EDITOR_SPLIT_LAYOUT,
  EDITOR_SPLIT_LAYOUT_PERSIST_DEBOUNCE_MS,
  EDITOR_SPLIT_LAYOUT_SCHEMA_VERSION,
  BROWSER_SITE_POLICY,
  type BrowserSitePolicy,
} from "../components/editor/constants";
import {
  browserWebviewTabId,
  isFileTab,
  isBrowserTab,
  isSubAgentTab,
  type EditorTab,
} from "./editorTabs";
import {
  parsePaneStates,
  parseTabKindPane,
  parseTabPaneId,
  type EditorPaneState,
  type TabKindPaneBinding,
} from "./editorSplitLayout";
import { parseLegacyEditorSplitRoot } from "./workspaceLayoutPrefs";
import type { WorkspaceNode } from "./workspaceLayoutTree";

/** 统一把命令错误 / 任意异常折叠成可读字符串。 */
export function errMsg(e: unknown): string {
  return CommandError.is(e) ? e.message : String(e);
}

/** 磁盘上已经没有这个文件（移动、删除、Agent 写到了别的路径）。 */
export function isMissingDiskFileError(error: unknown): boolean {
  const message = errMsg(error);
  return (
    /os error 2\b/i.test(message) ||
    /\bENOENT\b/.test(message) ||
    /no such file or directory/i.test(message) ||
    /cannot find the (file|path) specified/i.test(message) ||
    message.includes("找不到指定的文件") ||
    message.includes("找不到指定的路径")
  );
}

let _persistMarkersTimer: ReturnType<typeof setTimeout> | null = null;

/** 防抖把 error / warning 标记快照落到后端 UI 偏好库（跨重启保留）。 */
export function persistMarkers(
  errorsByPath: Record<string, number>,
  warningsByPath: Record<string, number>,
): void {
  if (_persistMarkersTimer) clearTimeout(_persistMarkersTimer);
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return;
  _persistMarkersTimer = setTimeout(() => {
    invokeCmd(CMD.UI_PREF_SET, {
      key: PREF_KEY_EDITOR_ERRORS,
      value: JSON.stringify(errorsByPath),
      scopeToken,
    }).catch((e) => logger.error(`保存错误标记失败: ${errMsg(e)}`));
    invokeCmd(CMD.UI_PREF_SET, {
      key: PREF_KEY_EDITOR_WARNINGS,
      value: JSON.stringify(warningsByPath),
      scopeToken,
    }).catch((e) => logger.error(`保存警告标记失败: ${errMsg(e)}`));
  }, EDITOR_ERRORS_PERSIST_DEBOUNCE_MS);
}

/** 从 UI 偏好库读取并解析 `{path: count}` 计数快照；失败/无值返回空表。 */
export async function loadPersistedCounts(
  key: string,
  label: string,
): Promise<Record<string, number>> {
  let raw: string | null;
  try {
    raw = await invokeCmd(CMD.UI_PREF_GET, { key });
  } catch (e) {
    logger.error(`加载${label}标记失败: ${errMsg(e)}`);
    return {};
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object") return {};
  const restored: Record<string, number> = {};
  for (const [p, n] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof n === "number" && n > 0) restored[p] = n;
  }
  return restored;
}

/**
 * 会话快照里单个标签的最小可序列化形态（discriminated union）。
 *
 * 向后兼容：旧快照里文件 tab 可能无 `kind` 字段或带已废弃的 `preview` 字段，
 * 读取时缺省按 `kind: "file"` 解析并忽略多余字段（见 `readSessionSnapshot`），
 * 下次落库即收敛为新形态。
 */
export type SessionTab = (
  | { kind: "file"; path: string }
  | {
      kind: "browser";
      /** 稳定 UUID：用于重启后恢复同一个浏览器标签 id，保证 activeKey 可命中。 */
      uuid: string;
      url: string;
      title: string;
      policy: BrowserSitePolicy;
      keepAlive: boolean;
      /** 前进/后退历史栈与游标（跨重启保留；旧快照缺省回落到 `[url]` / `0`）。 */
      history: string[];
      historyIndex: number;
    }
  /** 子代理实况标签：仅存身份（workerId）与显示名，内容重启后从隐藏线程补水。 */
  | { kind: "sub_agent"; workerId: string; title: string }
) & {
  /** 固定标签；旧快照缺省即未固定。 */
  pinned?: boolean;
};

/** 会话快照：打开的标签与激活标签 id。 */
export interface SessionSnapshot {
  open: SessionTab[];
  active: string | null;
}

/** 把运行期标签集合投影成最小可序列化快照（丢弃运行态：内容 / hot 状态等）。 */
function snapshotOf(tabs: readonly EditorTab[], activeKey: string | null): SessionSnapshot {
  const open: SessionTab[] = [];
  for (const t of tabs) {
    const pinned = t.pinned ? { pinned: true } : {};
    if (isFileTab(t)) {
      open.push({ kind: "file", path: t.path, ...pinned });
    } else if (isBrowserTab(t)) {
      open.push({
        kind: "browser",
        uuid: browserWebviewTabId(t.id),
        url: t.url,
        title: t.title,
        policy: t.policy,
        keepAlive: t.keepAlive,
        history: t.history,
        historyIndex: t.historyIndex,
        ...pinned,
      });
    } else if (isSubAgentTab(t)) {
      open.push({ kind: "sub_agent", workerId: t.workerId, title: t.title, ...pinned });
    }
  }
  return { open, active: activeKey };
}

/** 校验持久化的站点策略字面量；未知值回落到 `external`。 */
function coercePolicy(value: unknown): BrowserSitePolicy {
  const known = Object.values(BROWSER_SITE_POLICY) as string[];
  return typeof value === "string" && known.includes(value)
    ? (value as BrowserSitePolicy)
    : BROWSER_SITE_POLICY.EXTERNAL;
}

/** 从 UI 偏好库读取并校验会话快照；缺失 / 解析失败返回空快照。 */
export async function readSessionSnapshot(): Promise<SessionSnapshot> {
  const empty: SessionSnapshot = { open: [], active: null };
  let raw: string | null;
  try {
    raw = await invokeCmd(CMD.UI_PREF_GET, { key: PREF_KEY_EDITOR_SESSION });
  } catch (e) {
    logger.error(`加载编辑器会话失败: ${errMsg(e)}`);
    return empty;
  }
  if (!raw) return empty;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (!parsed || typeof parsed !== "object") return empty;
  const obj = parsed as { open?: unknown; active?: unknown };
  const open: SessionTab[] = [];
  if (Array.isArray(obj.open)) {
    for (const raw of obj.open) {
      if (!raw || typeof raw !== "object") continue;
      const it = raw as Record<string, unknown>;
      const pinned = it.pinned === true ? { pinned: true } : {};
      // 浏览器标签：需带 kind === "browser" + 合法 url。
      if (it.kind === "browser") {
        if (typeof it.url !== "string") continue;
        // 历史栈校验：仅留字符串项；空/非法回落到 [url]；游标越界则钳到末尾。
        const histRaw = Array.isArray(it.history)
          ? it.history.filter((h): h is string => typeof h === "string")
          : [];
        const history = histRaw.length > 0 ? histRaw : [it.url];
        let historyIndex =
          typeof it.historyIndex === "number" ? Math.trunc(it.historyIndex) : history.length - 1;
        if (historyIndex < 0 || historyIndex >= history.length) historyIndex = history.length - 1;
        open.push({
          kind: "browser",
          uuid: typeof it.uuid === "string" ? it.uuid : "",
          url: it.url,
          title: typeof it.title === "string" ? it.title : tEditor("browser.newTabTitle"),
          policy: coercePolicy(it.policy),
          keepAlive: it.keepAlive === true,
          history,
          historyIndex,
          ...pinned,
        });
        continue;
      }
      // 子代理标签：需带合法 workerId。
      if (it.kind === "sub_agent") {
        if (typeof it.workerId !== "string" || !it.workerId) continue;
        open.push({
          kind: "sub_agent",
          workerId: it.workerId,
          title: typeof it.title === "string" ? it.title : it.workerId,
          ...pinned,
        });
        continue;
      }
      // 文件标签（含无 kind 的旧快照）：需带 path；忽略已废弃的 preview 字段。
      if (typeof it.path === "string") {
        open.push({ kind: "file", path: it.path, ...pinned });
      }
    }
  }
  const active = typeof obj.active === "string" ? obj.active : null;
  return { open, active };
}

let _sessionPersistTimer: ReturnType<typeof setTimeout> | null = null;
let _sessionRestored = false;
let _sessionRestoreStarted = false;
let _lastSessionSig = "";

/**
 * 会话恢复的幂等护栏：首次调用置位并返回 `true`，重复调用返回 `false`。
 *
 * 防的是 `restoreSession` 被多次触发（React StrictMode 开发期 effect 双挂载、
 * 组件重挂载等）导致**浏览器标签翻倍**——文件标签经 `openFile` 按 path 去重不
 * 受影响，而浏览器标签是直接追加；叠加 `persistSession` 把翻倍结果写回快照，
 * 会在每次重启后成倍累积。同步置位（在任何 `await` 之前）也消除并发恢复竞态。
 */
export function beginSessionRestore(): boolean {
  if (_sessionRestoreStarted) return false;
  _sessionRestoreStarted = true;
  return true;
}

/** 仅供测试：复位会话恢复 / 持久化的模块级状态。 */
export function __resetSessionStateForTests(): void {
  _sessionRestoreStarted = false;
  _sessionRestored = false;
  _lastSessionSig = "";
}

/** 防抖把当前会话快照落到后端 UI 偏好库；恢复完成前（`_sessionRestored`）不写，避免空覆盖。 */
export function persistSession(tabs: readonly EditorTab[], activeKey: string | null): void {
  if (!_sessionRestored) return;
  const sig = JSON.stringify(snapshotOf(tabs, activeKey));
  if (sig === _lastSessionSig) return;
  _lastSessionSig = sig;
  if (_sessionPersistTimer) clearTimeout(_sessionPersistTimer);
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return;
  _sessionPersistTimer = setTimeout(() => {
    invokeCmd(CMD.UI_PREF_SET, { key: PREF_KEY_EDITOR_SESSION, value: sig, scopeToken }).catch(
      (e) => logger.error(`保存编辑器会话失败: ${errMsg(e)}`),
    );
  }, EDITOR_SESSION_PERSIST_DEBOUNCE_MS);
}

/** 标记会话已恢复，并以当前状态作为基准签名（避免恢复后立即重复落库）。 */
export function markSessionRestored(tabs: readonly EditorTab[], activeKey: string | null): void {
  _sessionRestored = true;
  _lastSessionSig = JSON.stringify(snapshotOf(tabs, activeKey));
}

/* ------------------------------------------------------------------ *
 * 编辑工作区分屏快照（独立于 session 快照，便于单独回滚）
 * ------------------------------------------------------------------ */

/**
 * 分屏快照：各 pane 激活 tab + tab→pane 归属 + 种类固定表 + 当前 active pane。
 *
 * 分屏组的**排布**不在这里——它是工作区布局树的一部分（见 `workspaceLayoutPrefs`）。
 */
export interface SplitLayoutSnapshot {
  panes: EditorPaneState[];
  tabPaneId: Record<string, string>;
  tabKindPane: TabKindPaneBinding;
  activePaneId: string;
}

/**
 * 读回来的快照，外加 v1 里那棵编辑器内部分屏树（仅用于一次性嫁接到布局树）。
 * 退役：最早 0.5.0 删除 `legacyEditorSplit` 与 `parseLegacyEditorSplitRoot`。
 */
export interface RestoredSplitLayout extends SplitLayoutSnapshot {
  legacyEditorSplit: WorkspaceNode | null;
}

/**
 * 读取并校验分屏快照；缺失 / 解析失败一律返回 `null`，调用方据此回退单 pane
 * （仍可按 `PREF_KEY_EDITOR_SESSION` 恢复已打开标签）。
 */
export async function readSplitLayoutSnapshot(): Promise<RestoredSplitLayout | null> {
  let raw: string | null;
  try {
    raw = await invokeCmd(CMD.UI_PREF_GET, { key: PREF_KEY_EDITOR_SPLIT_LAYOUT });
  } catch (e) {
    logger.error(`加载编辑器分屏布局失败: ${errMsg(e)}`);
    return null;
  }
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    logger.warn("编辑器分屏布局快照解析失败，回退单分屏");
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  return {
    panes: parsePaneStates(obj.panes),
    tabPaneId: parseTabPaneId(obj.tabPaneId),
    tabKindPane: parseTabKindPane(obj.tabKindPane),
    activePaneId: typeof obj.activePaneId === "string" ? obj.activePaneId : "",
    legacyEditorSplit: parseLegacyEditorSplitRoot(obj.splitRoot),
  };
}

let _splitLayoutPersistTimer: ReturnType<typeof setTimeout> | null = null;
let _splitLayoutRestored = false;
let _lastSplitLayoutSig = "";

function splitLayoutSig(snapshot: SplitLayoutSnapshot): string {
  return JSON.stringify({
    version: EDITOR_SPLIT_LAYOUT_SCHEMA_VERSION,
    panes: snapshot.panes,
    tabPaneId: snapshot.tabPaneId,
    tabKindPane: snapshot.tabKindPane,
    activePaneId: snapshot.activePaneId,
  });
}

/** 防抖把分屏布局快照落库；恢复完成前不写，避免启动期空覆盖已存布局。 */
export function persistSplitLayout(snapshot: SplitLayoutSnapshot): void {
  if (!_splitLayoutRestored) return;
  const sig = splitLayoutSig(snapshot);
  if (sig === _lastSplitLayoutSig) return;
  _lastSplitLayoutSig = sig;
  if (_splitLayoutPersistTimer) clearTimeout(_splitLayoutPersistTimer);
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return;
  _splitLayoutPersistTimer = setTimeout(() => {
    invokeCmd(CMD.UI_PREF_SET, {
      key: PREF_KEY_EDITOR_SPLIT_LAYOUT,
      value: sig,
      scopeToken,
    }).catch((e) => logger.error(`保存编辑器分屏布局失败: ${errMsg(e)}`));
  }, EDITOR_SPLIT_LAYOUT_PERSIST_DEBOUNCE_MS);
}

/** 标记分屏布局已恢复，并以当前快照作为基准签名（避免恢复后立即重复落库）。 */
export function markSplitLayoutRestored(snapshot: SplitLayoutSnapshot): void {
  _splitLayoutRestored = true;
  _lastSplitLayoutSig = splitLayoutSig(snapshot);
}
