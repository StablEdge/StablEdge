/**
 * 当前前端所在窗口的身份（多窗口）。
 *
 * `main` 是启动时的主窗口；运行期新建的工作区窗口 label 为 `workspace-*`。
 * 岛形态、系统托盘的"关闭 = 收起到托盘 / 退出"只属于 `main`，其它窗口的关闭按钮
 * 只关自己。取不到 Tauri 窗口元数据（单测 / 纯浏览器预览）时按 `main` 处理。
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { WINDOW_LABEL } from "../generated/ipc_constants";
import type { WindowThreadOwner, WindowThreadsSync } from "../generated/commands";
import { CMD } from "./commands";
import { invokeCmd } from "./invoke";

export function currentWindowLabel(): string {
  try {
    return getCurrentWindow().label;
  } catch {
    return WINDOW_LABEL.MAIN;
  }
}

/**
 * 真正跑在 Tauri 窗口里才为 true（单测 / 纯浏览器预览拿不到窗口元数据）。
 * 不经 `./invoke` 的 `isTauriRuntime`：大量单测只 mock 了那里的 `invokeCmd`。
 */
export function hasTauriWindow(): boolean {
  try {
    getCurrentWindow();
    return true;
  } catch {
    return false;
  }
}

export function isMainWindow(): boolean {
  return currentWindowLabel() === WINDOW_LABEL.MAIN;
}

// ---- 对话归窗口：一个对话同一时间只在一个窗口打开（业务封装见 features/multi-window/threadOwners） ----

/** 新建工作区窗口并在里面打开该对话（`null` = 空窗口），返回新窗口 label。 */
export function openThreadWindow(threadId: string | null): Promise<string> {
  return invokeCmd(CMD.THREAD_OPEN_IN_NEW_WINDOW, { threadId });
}

/** 把打开着该对话的另一个窗口拉到前台并切到它，返回那个窗口的 label。 */
export function focusThreadWindow(threadId: string): Promise<string> {
  return invokeCmd(CMD.THREAD_FOCUS_OWNER_WINDOW, { threadId });
}

/** 上报本窗口当前打开的全部对话；已被别的窗口占着的放在 `rejected` 里返回。 */
export function syncWindowThreads(threadIds: string[]): Promise<WindowThreadsSync> {
  return invokeCmd(CMD.WINDOW_THREADS_SYNC, { threadIds });
}

/** 除本窗口外各窗口打开着的对话。 */
export function listWindowThreadOwners(): Promise<WindowThreadOwner[]> {
  return invokeCmd(CMD.WINDOW_THREAD_OWNERS);
}

/** 新窗口启动时取一次「为哪条对话而开」，取后宿主即清掉；`main` 与空窗口为 `null`。 */
export function takeWindowBootThread(): Promise<string | null> {
  return invokeCmd(CMD.WINDOW_BOOT_THREAD);
}
