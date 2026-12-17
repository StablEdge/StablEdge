/**
 * 任务域小工具（纯函数、无 IO）。
 *
 * 原 `quickTask.ts` 的存活部分——快速任务表单已随画布化下线（任务
 * 一律经节点图创建 / 编辑，结构对齐视频创作），表单 ↔ 图映射层删除。
 */

export function makeTaskId(): string {
  return `task_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function makeRunId(): string {
  return `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** 一行一个条目；空白行忽略（script args / agent 工具白名单共用）。 */
export function parseLinesText(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
}
