/** TailClampBox 的样式常量：类名必须是字面量，Tailwind 才能扫描生成。 */

/** 收起态默认显示的行数。 */
export const TAIL_CLAMP_DEFAULT_LINES = 4;

/** 行数经 CSS 变量传入，高度按 `lh`（当前行高）计算，不依赖字号档。 */
export const TAIL_CLAMP_LINES_VAR = "--tail-clamp-lines";

/** 收起态：贴底排列，超出的旧内容从顶部溢出被裁掉。 */
export const TAIL_CLAMP_COLLAPSED_CLASS =
  "flex max-h-[calc(var(--tail-clamp-lines)*1lh)] flex-col justify-end overflow-hidden";

/** 顶部一行渐隐。mask 只取 alpha，black 仅作不透明遮罩，不是可见颜色。 */
export const TAIL_CLAMP_FADE_CLASS =
  "[mask-image:linear-gradient(to_bottom,transparent,black_1lh)]";

export const TAIL_CLAMP_STATE_TAIL = "tail";
export const TAIL_CLAMP_STATE_FULL = "full";
