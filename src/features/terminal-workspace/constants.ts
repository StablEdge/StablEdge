export const TERMINAL_OSC_SHELL_INTEGRATION = 633;
export const TERMINAL_INTEGRATION_MARKER = "stabledge";

export const TERMINAL_HISTORY_CHANGED_EVENT = "stabledge:terminal-history-changed";
export const TERMINAL_FOCUS_EVENT = "stabledge:terminal-focus";

export const TERMINAL_HISTORY_LIST_LIMIT = 500;
export const TERMINAL_HISTORY_LATEST_LIMIT = 1;
/** 历史弹窗角标里主修饰键之后的部分；主修饰键按平台显示（TerminalWorkspacePane 认 Ctrl / ⌘）。 */
export const TERMINAL_HISTORY_SHORTCUT_SUFFIX = "Alt+Shift+H";
export const TERMINAL_HISTORY_OPEN_KEY = "h";
export const TERMINAL_HISTORY_RERUN_KEY = "r";
export const TERMINAL_COMMAND_SUBMIT = "\r";
export const KEY_ARROW_DOWN = "ArrowDown";
export const KEY_ARROW_UP = "ArrowUp";
export const KEY_ENTER = "Enter";
/** 终端里 Ctrl+Shift+C / V 复制粘贴（按物理键位 `KeyboardEvent.code` 认，不受键盘布局影响）。 */
export const TERMINAL_COPY_CODE = "KeyC";
export const TERMINAL_PASTE_CODE = "KeyV";
