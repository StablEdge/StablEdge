// office-worker 起子进程（powershell 读注册表等）的统一选项：宿主无控制台拉起本 worker，它再起
// 控制台程序时不带 windowsHide，Windows 会给子进程配一个可见的 conhost 黑窗。所有 child_process
// 调用都包一层 withHiddenWindow(...)，`check:host-spawn-no-window` 认这个 helper。
// windowsHide 放在最后，调用方传进来的同名选项改不掉它。

/** 隐藏窗口的选项片段（只读）。 */
export const HIDDEN_WINDOW_OPTIONS = Object.freeze({ windowsHide: true });

/** 返回带 `windowsHide: true` 的新选项对象，不修改入参。 */
export function withHiddenWindow(options = {}) {
  return { ...options, windowsHide: true };
}
