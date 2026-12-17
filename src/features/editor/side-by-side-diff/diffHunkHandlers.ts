import type { EditChange } from "../../../generated/commands";
import { confirmHunkEdit, revertHunkEdit } from "../../../components/editor/hunkActions";
import type { HunkActionCallbacks } from "../../../components/editor/hunkActionWidget";
import type { DiffHunk } from "../../../components/editor/gitHunks";

/** 按 hunk 操作时读取的最新口径（经 ref 取，避免回调闭包住旧值）。 */
export interface DiffHunkContext {
  threadId: string | null;
  /** 标签路径：撤销写回编辑器标签用。 */
  path: string;
  change: EditChange | undefined;
  /** 左侧基准（只有「本对话改动前」才可操作）。 */
  baseline: string | null;
  actionable: boolean;
  /** 右侧当前内容。 */
  current: string;
}

/**
 * 把并排视图里的「保留 / 撤销」映射到单栏同一套 `hunkActions`：
 * 保留 → `confirmHunkEdit`（把这一块并进基线，返回新基线交给视图换左侧）；
 * 撤销 → `revertHunkEdit`（把这一块写回基线行并保存，右侧随标签内容刷新）。
 * 写盘与改动栏刷新都在 `hunkActions` 里，这里不另写一套。
 */
export function createDiffHunkHandlers(
  read: () => DiffHunkContext,
  onBaselineChange: (path: string, baseline: string) => void,
): HunkActionCallbacks {
  return {
    onConfirmHunk: (hunk: DiffHunk) => {
      const ctx = read();
      if (!ctx.actionable || ctx.baseline === null || !ctx.threadId || !ctx.change) return;
      void confirmHunkEdit(ctx.threadId, ctx.change, ctx.baseline, ctx.current, hunk).then(
        (next) => {
          if (next !== null) onBaselineChange(ctx.path, next);
        },
      );
    },
    onRevertHunk: (hunk: DiffHunk) => {
      const ctx = read();
      if (!ctx.actionable || ctx.baseline === null || !ctx.threadId) return;
      void revertHunkEdit(ctx.threadId, ctx.path, ctx.baseline, ctx.current, hunk);
    },
  };
}
