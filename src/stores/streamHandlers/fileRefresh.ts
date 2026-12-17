/**
 * agent `file_*` 写盘工具 / `terminal` 命令结果驱动的工作区即时刷新（节流）。
 *
 * Bug 修复背景：agent 写盘过程中文件树 / 编辑器零通知，只在流结束才刷新，
 * 实时性极差。这里复用既有 `tool_result` 帧（零新增 IPC），收到文件变更类
 * 工具结果时节流触发（0.4.0 P1-4：shell/terminal 跑完命令后文件工作区不刷新，
 * 把 `terminal` 的 execute / wait / kill 也纳入，无路径可定位时整树刷新）：
 * - `bumpFileTree()`：项目文件树已订阅 `fileTreeNonce`，自增即整树刷新；
 * - `notifyDiskChanged()`：已打开的编辑器标签、本地 HTML 预览、内嵌预览按 stat 核对后重载；
 * - `git.refresh()`：固定在内容重载之后，避免 diff 基线早于内容到位。
 *
 * 节流（而非防抖）的理由见 `FILE_REFRESH_THROTTLE_MS` 注释：连续 tool_result
 * 下防抖永不触发，节流保证最迟每个窗口刷新一次。
 */
import { FILE_REFRESH_THROTTLE_MS } from "../../components/Chat/constants";
import { useGitStore } from "../gitStore";
import { useWorkspaceStore } from "../workspaceStore";
import { extractEditedPath, isFileEditTool } from "./toolFileEdits";
import { DISK_SYNC_SOURCE, notifyDiskChanged } from "../../features/editor/disk-sync/diskSync";
import { EDIT_CHANGES_REFRESH_SKIPPED_TOOLS, TERMINAL_TOOL_NAME } from "./toolRefreshConstants";

export { TERMINAL_TOOL_NAME };

/**
 * 会改变磁盘内容的 file_* 工具全集（file_read / file_list 等只读工具不在内）。
 * 以 `python/app/tools/file_ops.py` 实际导出为准源。
 */
/** 是否为会改变磁盘内容的文件工具（大小写不敏感，防御上游命名波动）。 */
export function isFileMutationTool(toolName: string, input?: unknown): boolean {
  return isFileEditTool(toolName.toLowerCase(), input);
}

/**
 * 终端动作中「结果回来时磁盘可能已被改动」的子集：
 * - `execute`：oneshot 已跑完；persistent 已启动进程（可能已开始写盘）；
 * - `wait`：观察到进程新输出 / 退出，长任务（构建、下载、生成）通常在此刻落盘；
 * - `kill`：进程被结束，已写出的部分文件应可见。
 * `read` 纯读、`write` 只是送入一行输入（真正的效果要等随后的 wait），不在内。
 */
const TERMINAL_MUTATION_ACTIONS: ReadonlySet<string> = new Set(["execute", "wait", "kill"]);

/** 统一 Office 工具名，与 `python/app/tools/office_tool.py` 对齐。 */
export const OFFICE_TOOL_NAME = "office";

/** Office 工具中会改写目标文件的动作（读取、检查版式、建检查点、列版本不改文件）。 */
const OFFICE_MUTATION_ACTIONS: ReadonlySet<string> = new Set([
  "create_blank",
  "apply_changes",
  "restore_version",
]);

function toolInputObject(input: unknown): Record<string, unknown> | null {
  let obj: unknown = input;
  if (typeof input === "string") {
    const s = input.trim();
    if (!s) return null;
    try {
      obj = JSON.parse(s);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  return obj as Record<string, unknown>;
}

function toolAction(input: unknown): string | null {
  const action = toolInputObject(input)?.action;
  return typeof action === "string" ? action : null;
}

/** 是否为「可能已改动工作区磁盘」的终端工具调用（无法定位路径，需整树刷新）。 */
export function isTerminalMutationTool(toolName: string, input?: unknown): boolean {
  if (toolName.toLowerCase() !== TERMINAL_TOOL_NAME) return false;
  const action = toolAction(input);
  return action !== null && TERMINAL_MUTATION_ACTIONS.has(action);
}

/** 是否为改写 Office 文件的调用（新建 / 应用修改 / 恢复版本）。 */
export function isOfficeMutationTool(toolName: string, input?: unknown): boolean {
  if (toolName.toLowerCase() !== OFFICE_TOOL_NAME) return false;
  const action = toolAction(input);
  return action !== null && OFFICE_MUTATION_ACTIONS.has(action);
}

/**
 * 是否为任何可能改动工作区磁盘的工具结果（file_* / office 精确路径 + terminal 整树）。
 * 流式 `tool_result` 处理以此判定是否触发 {@link scheduleFileMutationRefresh}。
 */
export function isWorkspaceMutationTool(toolName: string, input?: unknown): boolean {
  return (
    isFileMutationTool(toolName, input) ||
    isOfficeMutationTool(toolName, input) ||
    isTerminalMutationTool(toolName, input)
  );
}

/**
 * 工具结果是否应立即刷新改动栏：写盘工具中去掉 {@link EDIT_CHANGES_REFRESH_SKIPPED_TOOLS}
 * （终端）。只管改动栏，文件树 / 编辑器 / git 仍按 {@link isWorkspaceMutationTool}。
 */
export function isEditChangesRefreshTool(toolName: string, input?: unknown): boolean {
  if (EDIT_CHANGES_REFRESH_SKIPPED_TOOLS.has(toolName.toLowerCase())) return false;
  return isWorkspaceMutationTool(toolName, input);
}

/** 写盘工具的目标路径；终端等无法定位时返回 null（调用方整树刷新）。 */
export function extractMutationPath(toolName: string, input: unknown): string | null {
  const name = toolName.toLowerCase();
  if (isOfficeMutationTool(name, input)) {
    const path = toolInputObject(input)?.path;
    return typeof path === "string" && path.trim() ? path : null;
  }
  return extractEditedPath(name, input);
}

let _lastRefreshAt = 0;
let _trailingTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
const _pendingPaths = new Set<string>();
let _requiresFullRefresh = false;

function runWorkspaceRefresh(): void {
  const workspace = useWorkspaceStore.getState();
  const paths = [..._pendingPaths];
  _pendingPaths.clear();
  const fullRefresh = _requiresFullRefresh || paths.length === 0;
  if (fullRefresh) {
    workspace.bumpFileTree();
  } else {
    workspace.invalidateFileTreePaths(paths);
  }
  _requiresFullRefresh = false;
  void (async () => {
    await notifyDiskChanged(fullRefresh ? null : paths, DISK_SYNC_SOURCE.TOOL_RESULT);
    const git = useGitStore.getState();
    if (paths.length > 0) {
      const roots = new Set(
        paths
          .map((changedPath) => git.repoRootForPath(changedPath))
          .filter((root): root is string => Boolean(root)),
      );
      if (roots.size > 0) {
        await Promise.all([...roots].map((root) => git.refresh(root)));
        return;
      }
    }
    await git.refresh();
  })();
}

/**
 * 节流触发一次工作区刷新：窗口外立即执行（首个写盘结果即时可见），
 * 窗口内合并为一次尾随执行（密集写盘不反复触盘）。
 */
export function scheduleFileMutationRefresh(changedPath?: string | null): void {
  const normalized = changedPath?.trim();
  if (normalized) _pendingPaths.add(normalized);
  else _requiresFullRefresh = true;
  const now = Date.now();
  const elapsed = now - _lastRefreshAt;
  if (elapsed >= FILE_REFRESH_THROTTLE_MS) {
    _lastRefreshAt = now;
    runWorkspaceRefresh();
    return;
  }
  if (_trailingTimer !== null) return;
  _trailingTimer = globalThis.setTimeout(() => {
    _trailingTimer = null;
    _lastRefreshAt = Date.now();
    runWorkspaceRefresh();
  }, FILE_REFRESH_THROTTLE_MS - elapsed);
}

/** 仅测试用：清空节流状态，保证用例之间互不串扰。 */
export function resetFileRefreshThrottleForTest(): void {
  if (_trailingTimer !== null) {
    globalThis.clearTimeout(_trailingTimer);
    _trailingTimer = null;
  }
  _lastRefreshAt = 0;
  _pendingPaths.clear();
  _requiresFullRefresh = false;
}
