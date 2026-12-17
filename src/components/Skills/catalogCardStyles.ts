/**
 * 能力卡片（技能 / 插件 / MCP）与远端控制渠道卡片共用的外框与按钮样式。
 *
 * 原先写在 `SkillCatalogCard.tsx` 里，远端控制页要复用同一份外框才抽到这里。
 *
 * Q388（用户 11-07，照 unslop 稿「建议值」）：内边距 20px；外框不靠 shadow-sm，改一圈
 * primary 文字色 8% 的细线（`border-line-hairline`，明暗同口径）；图标块与次按钮用
 * `bg-surface-card-control`，深色下比卡片底高一档。两类卡片一起变，字符串由
 * `catalogCardStyles.test.tsx` 锁定。
 *
 * 11-21（CLI 卡片重叠）：外框带 `min-w-0`。网格项默认 `min-width: auto`，没有断点的长路径会按
 * min-content 把卡片撑得比所在列宽，溢出到相邻列、被后面的卡片盖住。
 */

import { SELECTION_SELECTED_CLASS } from "../../shared/ui/selection/constants";

/** 卡片最小高度：外框与「添加」虚线卡共用，网格里一样高（150px，见 tailwind.config.ts 的 minHeight.catalog-card）。 */
const CATALOG_CARD_MIN_HEIGHT_CLASS = "min-h-catalog-card";

/** 可收缩：网格 / flex 项不按内容最小宽度撑大，长串在列宽内省略或换行。 */
export const CATALOG_SHRINK_CLASS = "min-w-0";

/** 单列可收缩轨道：列宽跟着容器走，不随内容最小宽度变大。 */
export const CATALOG_SINGLE_TRACK_CLASS = "grid-cols-[minmax(0,1fr)]";

/**
 * 卡片外再包一层的格子（CLI / MCP 卡片用）：grid 让卡片跟着网格行高撑满，同排卡片等高；
 * 可收缩 + 单列可收缩轨道，卡片不会超出所在的网格列。
 */
export const CATALOG_CARD_CELL_CLASS = `grid ${CATALOG_SHRINK_CLASS} ${CATALOG_SINGLE_TRACK_CLASS}`;

/** 单行省略：路径、命令、URL 这类没有断点的长串用，配合 `title` 悬停看全文。 */
export const CATALOG_TRUNCATE_CLASS = "truncate";

/** 多行描述：最多两行；没有断点的长串在词内折行，不被截在半行。 */
export const CATALOG_CLAMP_TEXT_CLASS = "line-clamp-2 break-words";

/** 卡片上半（图标、标题、元信息）的容器。 */
export const CATALOG_CARD_BODY_CLASS = `${CATALOG_SHRINK_CLASS} space-y-2`;

/** 能力卡片外框（骨架复用同一份，尺寸才对得上）。 */
export const CATALOG_CARD_CLASS = `flex ${CATALOG_CARD_MIN_HEIGHT_CLASS} ${CATALOG_SHRINK_CLASS} flex-col justify-between rounded-2xl border border-line-hairline bg-surface-elevated p-card`;

/** 多选选中的卡片：外框不变，底色换成「选中项」浅底（与 `shared/ui/selection` 同口径）。 */
export const CATALOG_CARD_SELECTED_CLASS = `flex ${CATALOG_CARD_MIN_HEIGHT_CLASS} ${CATALOG_SHRINK_CLASS} flex-col justify-between rounded-2xl border border-line-hairline ${SELECTION_SELECTED_CLASS} p-card`;

/** 可点击卡片追加的悬停 / 聚焦态（拼在外框后面，前面带一个空格）。 */
export const CATALOG_CARD_INTERACTIVE_CLASS =
  "cursor-pointer transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-line-strong";

/** 停用 / 暂停的卡片：上半（图标、标题、元信息）变淡，底部操作区保持清楚。 */
export const CATALOG_CARD_DIM_CLASS = "opacity-60";

/** 卡片底部操作按钮的统一样式（知识库插件卡片等外部卡片消费方复用）。 */
export const ACTION_BTN_CLASS =
  "flex items-center gap-1.5 rounded-lg bg-surface-card-control px-3 py-1.5 text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50";

/** 与 `ACTION_BTN_CLASS` 同尺寸的主色按钮：卡片上唯一要用户马上处理的那一步。 */
export const ACTION_BTN_PRIMARY_CLASS =
  "flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-body text-on-accent transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50";

/** 标题左侧的图标块（技能图标同款：32 见方、浅一层底、单色）。 */
export const CATALOG_ICON_BOX_CLASS =
  "flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-card-control text-fg-muted";

/** 「添加」入口：与卡片同尺寸的虚线卡，没有底色，悬停才出底色。 */
export const CATALOG_ADD_CARD_CLASS = `flex ${CATALOG_CARD_MIN_HEIGHT_CLASS} flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-line p-card text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-line-strong`;
