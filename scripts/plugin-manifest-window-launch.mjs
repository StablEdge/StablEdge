/**
 * `contributions.windows[].launch` 的打包前校验与签名规范化。与 Rust
 * `manifest::validate_v3_window_launch`（三条校验、报错字段逐字相同）、
 * `PluginWindowLaunch`（取值 `workspace` / `window` / `panel`，缺省 `workspace` 不进签名字节）
 * 以及 `plugin/protocol/v3/manifest.schema.json` 三处一致。
 */

export const WINDOW_LAUNCH_WORKSPACE = "workspace";
export const WINDOW_LAUNCH_WINDOW = "window";
export const WINDOW_LAUNCH_PANEL = "panel";
export const WINDOW_LAUNCH_VALUES = [
  WINDOW_LAUNCH_WORKSPACE,
  WINDOW_LAUNCH_WINDOW,
  WINDOW_LAUNCH_PANEL,
];

/** 与 Rust `ManifestError::InvalidField` 同文。 */
export const WINDOW_LAUNCH_MESSAGES = {
  value: 'launch 只能是 "workspace"、"window" 或 "panel"',
  singleInstance: "contributions.windows[].launch (requires single_instance)",
  duplicate: "contributions.windows[].launch (only one window per workspace may launch)",
  windowPanelConflict: "contributions.windows[].launch (window and panel cannot share a workspace)",
};

/**
 * 签名规范化：默认值 `workspace`（含缺省）整字段省略，与 Rust
 * `skip_serializing_if = "PluginWindowLaunch::is_default"` 一致，旧包签名字节不变；
 * `window` 与 `panel` 原样保留。
 */
export function canonicalWindowLaunch(window) {
  const next = { ...window };
  if (next.launch == null || next.launch === WINDOW_LAUNCH_WORKSPACE) delete next.launch;
  return next;
}

/**
 * 校验全部窗口；`report(windowId, message)` 收集错误。
 * `single_instance` 缺省按 true 处理（与 Rust 默认值一致）。
 * window 与 panel 同 workspace 时报在 `launch: "window"` 那个窗口上。
 */
export function validateWindowLaunch(windows, report) {
  const launchedWindows = new Map();
  const panelWorkspaces = new Set();
  for (const window of windows) {
    if (window.launch == null) continue;
    if (!WINDOW_LAUNCH_VALUES.includes(window.launch)) {
      report(window.id, WINDOW_LAUNCH_MESSAGES.value);
      continue;
    }
    if (window.launch === WINDOW_LAUNCH_PANEL) {
      panelWorkspaces.add(window.workspace);
      continue;
    }
    if (window.launch !== WINDOW_LAUNCH_WINDOW) continue;
    if (window.single_instance === false) {
      report(window.id, WINDOW_LAUNCH_MESSAGES.singleInstance);
      continue;
    }
    if (launchedWindows.has(window.workspace)) {
      report(window.id, WINDOW_LAUNCH_MESSAGES.duplicate);
      continue;
    }
    launchedWindows.set(window.workspace, window.id);
  }
  for (const [workspace, windowId] of launchedWindows) {
    if (panelWorkspaces.has(workspace)) {
      report(windowId, WINDOW_LAUNCH_MESSAGES.windowPanelConflict);
    }
  }
}
