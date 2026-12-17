/**
 * 对话区宽度手柄的视觉部件（样式稿 uiux-1117/column-handle）：一条两头渐隐的 1px 细线、一个
 * 4×36 的小抓手、一个宽度标签。只管长相，指针 / 键盘交互都在 ChatColumnResizeHandles。
 *
 * - 平时都不显示；悬停停留 120ms 后淡入（150ms），离开 150ms 淡出。抓手的高度跟着鼠标走，
 *   由覆盖层上的 `--chat-column-grip-y`（CHAT_COLUMN_GRIP_Y_VAR）给出（夹在列高 10%～90%）。
 * - 拖动中：本侧抓手品牌色、细线品牌色 35%；对侧同高出现品牌色 35% 的镜像抓手；本侧抓手内侧
 *   贴一个宽度标签，到上下限加「最大 / 最小」。拖动中不做过渡，跟手。
 * - 键盘聚焦（focus-visible）：抓手固定在中间、带焦点环，标签多一句操作提示。
 */
import { useTranslation } from "react-i18next";
import type { ColumnHandleLabel, ColumnHandleVisual } from "./columnGrip";
import type { ChatColumnEdge } from "./columnResize";

/** 悬停 120ms 后淡入、键盘聚焦立即显示、离开 150ms 淡出。 */
const FADE_IN =
  "opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-hover:delay-[120ms] group-focus-visible:opacity-100";
/** 拖动中常显、不做过渡。 */
const SHOWN = "opacity-100 transition-none";

const RAIL_CLASS =
  "pointer-events-none absolute inset-y-[6%] left-1/2 w-px -translate-x-1/2 [mask-image:linear-gradient(to_bottom,transparent,black_18%,black_82%,transparent)]";
const RAIL_VISUAL: Record<ColumnHandleVisual, string> = {
  idle: `bg-fg/[0.08] ${FADE_IN}`,
  active: `bg-brand-500/35 ${SHOWN}`,
  mirror: "opacity-0",
};

const GRIP_CLASS =
  "pointer-events-none absolute left-1/2 top-[var(--chat-column-grip-y,50%)] h-9 w-1 -translate-x-1/2 -translate-y-1/2 rounded-sm";
const GRIP_VISUAL: Record<ColumnHandleVisual, string> = {
  idle: `bg-fg-secondary/55 ${FADE_IN} group-focus-visible:top-1/2 group-focus-visible:outline group-focus-visible:outline-2 group-focus-visible:outline-offset-2 group-focus-visible:outline-focus`,
  active: `bg-brand-500 ${SHOWN}`,
  mirror: `bg-brand-500/35 ${SHOWN}`,
};

/**
 * 宽度标签浮在正文上（带阴影，不挤开内容），贴在抓手内侧 14px：命中区 w-3（12px）、抓手居中，
 * 标签距命中区外沿 20px（left-5 / right-5）正好是抓手中线往列里 14px。
 */
const LABEL_CLASS =
  "pointer-events-none absolute z-10 -translate-y-1/2 whitespace-nowrap rounded-md border border-line bg-surface-elevated px-2 py-1.5 text-micro leading-none text-fg-secondary shadow-chat-pop";
const LABEL_EDGE_CLASS: Record<ChatColumnEdge, string> = {
  left: "left-5",
  right: "right-5",
};
/** 拖动中跟着抓手高度；键盘聚焦时在中间，只在 focus-visible 时显示。 */
const LABEL_DRAG_CLASS = `top-[var(--chat-column-grip-y,50%)] ${SHOWN}`;
const LABEL_FOCUS_CLASS = "top-1/2 opacity-0 group-focus-visible:opacity-100";
const LABEL_VALUE_CLASS = "font-semibold tabular-nums text-fg";

export function ColumnHandleGrip({
  edge,
  visual,
  label,
}: {
  edge: ChatColumnEdge;
  visual: ColumnHandleVisual;
  label: ColumnHandleLabel | null;
}) {
  // 单位复用设置页「自定义宽度」的 px（各语种已登记为保留原文的单位符号），不另设一条「{{width}} px」。
  const { t } = useTranslation(["chat", "settings"]);
  const focusHint = visual === "idle";
  return (
    <>
      <span aria-hidden="true" className={`${RAIL_CLASS} ${RAIL_VISUAL[visual]}`} />
      <span
        aria-hidden="true"
        data-testid={`chat-column-grip-${edge}`}
        data-visual={visual}
        className={`${GRIP_CLASS} ${GRIP_VISUAL[visual]}`}
      />
      {label && visual !== "mirror" ? (
        <span
          aria-hidden="true"
          data-testid={`chat-column-width-label-${edge}`}
          className={`${LABEL_CLASS} ${LABEL_EDGE_CLASS[edge]} ${
            focusHint ? LABEL_FOCUS_CLASS : LABEL_DRAG_CLASS
          }`}
        >
          <b className={LABEL_VALUE_CLASS}>
            {`${label.width} ${t("settings:general.chatColumnCustomWidth.unit")}`}
          </b>
          {label.limit ? ` · ${t(`columnResize.${label.limit}`)}` : null}
          {focusHint ? ` · ${t("columnResize.keyHint")}` : null}
        </span>
      ) : null}
    </>
  );
}
