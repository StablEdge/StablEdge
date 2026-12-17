/**
 * 标题栏左上角的 StablEdge 标志：20px 折纸燕子（形状与原 D 折纸逐格一致；画布 `-1 -1 10 10`，
 * 四周各留一格，每格 2 像素）。
 *
 * - 平时黑白灰，跟随主题：深色白灰、浅色灰黑；鼠标放上去从左往右扫成 D 版三色蓝，移开后从左往右扫回。
 *   配色与节奏见 `foldSwallowConstants.ts`，实现与新建对话页的大图共用 `FoldSwallowMark`。
 * - 悬停热区 28px（图标 20px，四周各多 4px），负外边距抵消，标题栏布局不变；
 *   热区不带 `data-window-control`，在燕子上按下照样能拖动窗口。
 * - 传 `label` 时作为图片暴露给读屏；不传则按装饰处理。
 */
import { FoldSwallowMark } from "./FoldSwallowMark";
import {
  FOLD_TITLEBAR_HIT_SLOP_PX,
  FOLD_TITLEBAR_SIZE_PX,
  FOLD_VIEWBOX,
} from "./foldSwallowConstants";

export function AppTitlebarMark({ className, label }: { className?: string; label?: string }) {
  return (
    <FoldSwallowMark
      size={FOLD_TITLEBAR_SIZE_PX}
      viewBox={FOLD_VIEWBOX.PADDED}
      hitSlop={FOLD_TITLEBAR_HIT_SLOP_PX}
      className={className}
      label={label}
    />
  );
}
