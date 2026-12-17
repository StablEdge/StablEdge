import {
  CHAT_COLUMN_WIDTH_AUTO,
  CHAT_COLUMN_WIDTH_CUSTOM,
  CHAT_COLUMN_WIDTH_FILL,
  CHAT_COLUMN_WIDTH_STANDARD,
  type ChatColumnWidth,
  type ChatColumnWidthMode,
} from "../../../shared/theme/chatLayout";
import {
  CHAT_AUTO_TIERS,
  CHAT_COLUMN_TIER_HYSTERESIS_PX,
  CHAT_COLUMN_TIER_MIN_WIDTH_PX,
  CHAT_FILL_WIDTH_BUCKET_PX,
  type ChatAutoTier,
} from "./constants";

/**
 * 自动模式：按对话栏宽度算档位。进档看断点本身，退档要再窄过滞回量：已在某档（或更高档）时，
 * 该档的门槛下移 CHAT_COLUMN_TIER_HYSTERESIS_PX。都不够宽时为 null（标准档）。
 */
export function resolveChatColumnTier(
  widthPx: number,
  current: ChatAutoTier | null,
): ChatAutoTier | null {
  const currentRank = current ? CHAT_AUTO_TIERS.indexOf(current) : -1;
  let next: ChatAutoTier | null = null;
  CHAT_AUTO_TIERS.forEach((tier, rank) => {
    const hysteresis = rank <= currentRank ? CHAT_COLUMN_TIER_HYSTERESIS_PX : 0;
    if (widthPx >= CHAT_COLUMN_TIER_MIN_WIDTH_PX[tier] - hysteresis) next = tier;
  });
  return next;
}

/** 设置值 + 自动档测得的档位 → 实际生效的宽度档。 */
export function effectiveChatColumnWidth(
  mode: ChatColumnWidthMode,
  autoTier: ChatAutoTier | null,
): ChatColumnWidth {
  if (mode !== CHAT_COLUMN_WIDTH_AUTO) return mode;
  return autoTier ?? CHAT_COLUMN_WIDTH_STANDARD;
}

/** 铺满档按对话栏宽度分桶；宽度变化不跨桶时轮次高度缓存保留。 */
export function chatFillWidthBucket(widthPx: number): number {
  return Math.floor(widthPx / CHAT_FILL_WIDTH_BUCKET_PX);
}

/** 列宽不是固定上限的档：铺满跟对话栏宽度走，自定义跟用户设的像素值走。 */
function hasVariableWidth(width: ChatColumnWidth): boolean {
  return width === CHAT_COLUMN_WIDTH_FILL || width === CHAT_COLUMN_WIDTH_CUSTOM;
}

/**
 * 轮次实测高度缓存的 key：生效档位、问题导航是否让位、对话字号字体；铺满档列宽跟着对话栏
 * 宽度走、自定义档列宽跟着设置值走，再拼上宽度分桶。任一变化轮次高度都会变。
 */
export function chatColumnLayoutKey(
  width: ChatColumnWidth,
  fillBucket: number | null,
  navGutter: boolean,
  typographyKey: string,
): string {
  const tier = hasVariableWidth(width) && fillBucket !== null ? `${width}@${fillBucket}` : width;
  return `${tier}|${navGutter ? "nav" : "-"}|${typographyKey}`;
}
