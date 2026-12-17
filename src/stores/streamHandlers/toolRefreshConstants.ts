/**
 * 工具结果驱动刷新用到的工具名常量（文件树 / 编辑器 / git 刷新与改动栏刷新共用）。
 */

/** agent 统一终端工具名，与 `python/app/tools/shell_tool.py` `TerminalTool.name` 对齐。 */
export const TERMINAL_TOOL_NAME = "terminal";

/**
 * 结果回来时不刷新改动栏的工具（小写名）。
 *
 * 终端命令说不清改了哪些文件，每条命令结果都刷新会让宿主对整段对话的全部改动
 * 反复整读基线与当前文件（长对话上千个文件时每次数千次文件操作）。终端写下的改动
 * 在一轮结束、切到对话时照常进改动栏；文件树 / 编辑器 / git 的刷新不受影响。
 */
export const EDIT_CHANGES_REFRESH_SKIPPED_TOOLS: ReadonlySet<string> = new Set([
  TERMINAL_TOOL_NAME,
]);
