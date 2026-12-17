import { useState, type ReactNode } from "react";
import {
  SLIDER_BUBBLE_BOUNDARY_ATTR,
  SteppedSlider,
  type SteppedSliderEnds,
} from "../../../shared/ui/SteppedSlider";

/** 滑条整体宽度（含两端「A」）：px 写死，改根字号时轨道不跟着伸缩。 */
export const SETTINGS_SLIDER_WIDTH_PX = 260;
/**
 * 当前档文字的定宽（px）：按最大档（5xl）下最长的「第 4 档 · 默认」一次留够，文字变长、
 * 字号变大时控件区不跟着变宽，滑条也不挪位。
 */
export const SETTINGS_SLIDER_VALUE_WIDTH_PX = 210;
const SETTINGS_SLIDER_CONTROL_GAP_PX = 12;
/** 控件区（当前档文字 + 间距 + 滑条）的最大宽度：宽窗口下就是这么宽，窄窗口下只缩滑条。 */
export const SETTINGS_SLIDER_CONTROL_WIDTH_PX =
  SETTINGS_SLIDER_VALUE_WIDTH_PX + SETTINGS_SLIDER_CONTROL_GAP_PX + SETTINGS_SLIDER_WIDTH_PX;

export interface SettingsSliderStep<T> {
  value: T;
  /** 刻度下方的小字；不写就不标。 */
  label?: string;
}

export interface SettingsSliderRowProps<T> {
  title: ReactNode;
  description?: ReactNode;
  hint?: ReactNode;
  /** 各档，从小到大；每档一个刻度。 */
  steps: readonly SettingsSliderStep<T>[];
  value: T;
  /** 每跨过一档调用一次，拖动途中即时生效。 */
  onChange: (value: T) => void;
  /** 默认档：这一档没写 `label` 时，刻度下方标 `defaultMark`。 */
  defaultValue?: T;
  defaultMark?: string;
  /** 当前档的显示文字：行右侧和读屏念的值共用，例如「第 4 档 · 默认」。 */
  formatValue: (value: T) => string;
  /** 轨道两端的小号 / 大号「A」提示。 */
  ends?: SteppedSliderEnds;
  /** `title` 不是纯文本时给滑条一个可读名。 */
  ariaLabel?: string;
  /** 拖动中只预览、松手才调 onChange（见 SteppedSlider）。行右侧的当前档文字跟着预览走。 */
  commitOnRelease?: boolean;
  /** 手柄上方的预览气泡（见 SteppedSlider 的 `bubble`）。 */
  bubble?: (value: T) => ReactNode;
}

/**
 * 分段滑条设置行：标题在左，当前档文字和滑条在右。滑条就是 `SteppedSlider`，这里只管
 * 设置行的布局和刻度标注。滑条贴右且定宽，当前档文字在它左边，文字随字号变宽时滑条不挪位。
 */
export function SettingsSliderRow<T>({
  title,
  description,
  hint,
  steps,
  value,
  onChange,
  defaultValue,
  defaultMark,
  formatValue,
  ends,
  ariaLabel,
  commitOnRelease,
  bubble,
}: SettingsSliderRowProps<T>) {
  const [preview, setPreview] = useState<{ value: T } | null>(null);
  const shown = preview ? preview.value : value;
  const values = steps.map((step) => step.value);
  const nodeLabel = (_: T, index: number) => {
    const step = steps[index];
    if (step.label) return step.label;
    return defaultValue !== undefined && step.value === defaultValue ? defaultMark : undefined;
  };
  return (
    <div
      className="flex items-center justify-between gap-4 px-4 py-3.5"
      {...{ [SLIDER_BUBBLE_BOUNDARY_ATTR]: "" }}
    >
      {/* 不加 min-w-0：标题列最窄等于内容宽度（nowrap 的标题），窄窗口下压缩只落到滑条上。 */}
      <div className="flex-1">
        <div
          className="whitespace-nowrap text-body font-medium text-fg"
          data-testid="settings-slider-title"
        >
          {title}
        </div>
        {description ? <p className="mt-0.5 text-caption text-fg-muted">{description}</p> : null}
        {hint ? <p className="mt-1 text-caption text-fg-subtle">{hint}</p> : null}
      </div>
      <div
        className="flex min-w-0 items-center"
        // flex: 0 1 <控件宽>：宽窗口下标题列吃掉剩余空间、控件区保持原宽贴右；空间不够时只有控件区
        // 收缩（标题列 basis 为 0，最窄只到内容宽度）。用 w-full 当 basis 会让行进入整体收缩模式，
        // 标题列被压到 min-content，描述会一词一行。
        style={{
          flexBasis: SETTINGS_SLIDER_CONTROL_WIDTH_PX,
          maxWidth: SETTINGS_SLIDER_CONTROL_WIDTH_PX,
          gap: SETTINGS_SLIDER_CONTROL_GAP_PX,
        }}
        data-testid="settings-slider-control"
      >
        <span
          className="shrink-0 whitespace-nowrap text-end text-caption text-fg-muted"
          style={{ width: SETTINGS_SLIDER_VALUE_WIDTH_PX }}
          aria-hidden="true"
          data-testid="settings-slider-value"
        >
          {formatValue(shown)}
        </span>
        <SteppedSlider
          values={values}
          value={value}
          onChange={onChange}
          label={ariaLabel ?? (typeof title === "string" ? title : "slider")}
          valueText={formatValue}
          nodeLabel={nodeLabel}
          ends={ends}
          widthPx={SETTINGS_SLIDER_WIDTH_PX}
          className="min-w-0"
          commitOnRelease={commitOnRelease}
          onPreviewChange={(next) => setPreview(next === null ? null : { value: next })}
          bubble={bubble}
        />
      </div>
    </div>
  );
}
