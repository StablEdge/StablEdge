import type { ReactNode } from "react";

/** 堆叠层数（叠在主卡片下方的伪卡片数）。 */
export const STACKED_CARD_LAYERS = 2;

/**
 * 每一层伪卡片的偏移与透明度，由近到远。只用语义 token（`bg-surface-*`），
 * 明暗主题由 token 自身切换，不写 `dark:` 配对。
 */
const LAYER_CLASSES: readonly string[] = [
  "inset-x-2 -bottom-1.5 opacity-80",
  "inset-x-4 -bottom-3 opacity-50",
];
const LAYER_BASE_CLASS = "pointer-events-none absolute top-2 rounded-2xl shadow-sm";
/** 堆叠层默认的底色。 */
export const STACKED_LAYER_DEFAULT_TONE_CLASS = "bg-surface-active";
/** 主卡片所在层的默认样式：相对定位，盖在堆叠层上面。 */
export const STACKED_CONTENT_DEFAULT_CLASS = "relative";

interface StackedCardShellProps {
  children: ReactNode;
  /** 是否画出下方的堆叠层；展开后可以收掉，看起来就是一张普通卡片。 */
  stacked?: boolean;
  className?: string;
  /** 堆叠层的底色 / 描边（语义 token），跟着主卡片的颜色走；缺省是中性灰。 */
  layerToneClass?: string;
  /** 主卡片所在层的样式；缺省只有相对定位。网格里要等高时追加格子类（须保留 `relative`）。 */
  contentClassName?: string;
}

/**
 * 通用堆叠外壳：把一张卡片（如 `SkillCatalogCard`）垫上两层伪卡片，表示「一组」。
 * Skill 合集先用，新对话的待办摞（换了层的底色）也用它，以后 MCP / CLI 的分组卡片共用。
 */
export function StackedCardShell({
  children,
  stacked = true,
  className,
  layerToneClass = STACKED_LAYER_DEFAULT_TONE_CLASS,
  contentClassName = STACKED_CONTENT_DEFAULT_CLASS,
}: StackedCardShellProps) {
  return (
    <div className={`relative${className ? ` ${className}` : ""}`} data-stacked={stacked}>
      {/* 定位元素按 DOM 顺序叠放：远层先画，主卡片最后画在最上面，不用负 z-index。 */}
      {stacked &&
        LAYER_CLASSES.slice(0, STACKED_CARD_LAYERS)
          .map((layerClass) => (
            <div
              key={layerClass}
              aria-hidden
              data-testid="stacked-card-layer"
              className={`${LAYER_BASE_CLASS} ${layerClass} ${layerToneClass}`}
            />
          ))
          .reverse()}
      <div className={contentClassName}>{children}</div>
    </div>
  );
}
