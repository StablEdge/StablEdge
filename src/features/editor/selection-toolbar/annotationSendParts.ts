/** 标注发送按钮的外观与选目标规则（Markdown 预览的发送条与 Office 编辑器的标注底栏共用）。 */
import type { ComposerTarget } from "../../chat/composerTargets";

/** 品牌色胶囊按钮；禁用时转灰。 */
export const ANNOTATION_FAB_CLASS =
  "flex h-10 items-center gap-2 bg-brand-500 px-4 text-caption font-medium text-on-accent transition-colors hover:bg-brand-600 disabled:cursor-not-allowed disabled:bg-surface-active disabled:text-fg-subtle";

/** 用户选过的分屏优先，其次聚焦的分屏，再其次最左边的。 */
export function pickComposerTarget(
  targets: readonly ComposerTarget[],
  chosen: string | null,
): ComposerTarget | null {
  return (
    targets.find((target) => target.threadId === chosen) ??
    targets.find((target) => target.focused) ??
    targets[0] ??
    null
  );
}
