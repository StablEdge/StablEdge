export interface IntroRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface IntroSize {
  width: number;
  height: number;
}

/** 卡片与高亮区的间距（px）。 */
export const INTRO_CARD_GAP_PX = 16;
/** 卡片与视口边缘的最小留白（px）。 */
export const INTRO_VIEWPORT_MARGIN_PX = 12;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/**
 * 说明卡片的位置：依次尝试高亮区右侧、左侧、下方、上方，取第一个放得下的；
 * 都放不下（高亮区几乎占满窗口）或没有高亮区时居中。另一个轴向贴着高亮区中线，
 * 再夹进视口。
 */
export function placeIntroCard(
  target: IntroRect | null,
  card: IntroSize,
  viewport: IntroSize,
): { top: number; left: number } {
  const margin = INTRO_VIEWPORT_MARGIN_PX;
  const gap = INTRO_CARD_GAP_PX;
  const maxLeft = viewport.width - card.width - margin;
  const maxTop = viewport.height - card.height - margin;
  const centered = {
    top: clamp((viewport.height - card.height) / 2, margin, maxTop),
    left: clamp((viewport.width - card.width) / 2, margin, maxLeft),
  };
  if (!target) return centered;

  const alongY = clamp(target.top + target.height / 2 - card.height / 2, margin, maxTop);
  const alongX = clamp(target.left + target.width / 2 - card.width / 2, margin, maxLeft);

  const right = target.left + target.width + gap;
  if (right <= maxLeft) return { top: alongY, left: right };

  const left = target.left - gap - card.width;
  if (left >= margin) return { top: alongY, left };

  const below = target.top + target.height + gap;
  if (below <= maxTop) return { top: below, left: alongX };

  const above = target.top - gap - card.height;
  if (above >= margin) return { top: above, left: alongX };

  return centered;
}
