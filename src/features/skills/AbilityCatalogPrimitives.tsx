import type { ReactNode } from "react";
import { Search } from "../../shared/ui/icons";
import { CATALOG_CARD_CLASS } from "../../components/Skills/SkillCatalogCard";
import { CardSkeletonGrid, type CardSkeletonFooter } from "../../shared/ui/CardSkeleton";

const ABILITY_CATALOG_GRID_LAYOUT =
  "grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(320px,1fr))]";
/** 能力 / 远端控制卡片网格：卡片挂载时逐张淡入（`index.css` 的 `sd-card-stagger`）。 */
export const ABILITY_CATALOG_GRID_CLASS = `${ABILITY_CATALOG_GRID_LAYOUT} sd-card-stagger`;
/** 翻页 / 搜索时旧结果先变淡等新数据，不退回骨架、不跳动。 */
export const ABILITY_CATALOG_STALE_CLASS = "pointer-events-none opacity-50 transition-opacity";
/** 首屏骨架数：大致铺满两行。 */
export const ABILITY_SKELETON_COUNT = 8;

export function AbilityCatalogSearch({
  value,
  placeholder,
  onChange,
  onSubmit,
}: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  onSubmit?: (value: string) => void;
}) {
  return (
    <div className="relative">
      <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-fg-subtle" />
      <input
        type="text"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onSubmit?.(value);
        }}
        placeholder={placeholder}
        className="w-full rounded-xl bg-surface-elevated py-2 pl-9 pr-3 text-body text-fg shadow-sm outline-none transition-colors placeholder:text-fg-subtle focus:bg-surface-hover"
      />
    </div>
  );
}

/** 卡片网格首屏加载：与真卡片同尺寸的骨架。 */
export function AbilityCatalogLoading({
  count = ABILITY_SKELETON_COUNT,
  leading = false,
  footer = "buttons",
}: {
  count?: number;
  leading?: boolean;
  footer?: CardSkeletonFooter;
}) {
  return (
    <CardSkeletonGrid
      count={count}
      gridClassName={ABILITY_CATALOG_GRID_LAYOUT}
      frameClassName={CATALOG_CARD_CLASS}
      leading={leading}
      footer={footer}
    />
  );
}

export function AbilityCatalogEmpty({
  icon,
  title,
  hint,
}: {
  icon: ReactNode;
  title: string;
  hint?: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center space-y-2 py-20 text-center text-fg-subtle">
      {icon}
      <p className="text-body text-fg-secondary">{title}</p>
      {hint && <p className="max-w-xl text-caption">{hint}</p>}
    </div>
  );
}
