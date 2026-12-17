export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  /** 这一项不可选（置灰）；悬停时显示 `disabledHint`。 */
  disabled?: boolean;
  disabledHint?: string;
}

export interface SegmentedChoiceProps<T extends string> {
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  /** 紧凑尺寸：放进高度固定的工具条（如编辑器文件工具条）时用。 */
  compact?: boolean;
  /** 整组的无障碍名称。 */
  ariaLabel?: string;
}

const GROUP_CLASS = "flex flex-wrap gap-0.5 rounded-lg border border-line bg-surface-hover p-0.5";
const GROUP_COMPACT_CLASS =
  "flex shrink-0 gap-0.5 rounded-md border border-line bg-surface-hover p-px text-caption";
const OPTION_CLASS = "max-w-[12rem] truncate rounded-md px-2.5 py-1 transition-colors";
const OPTION_COMPACT_CLASS = "truncate rounded px-1.5 py-px transition-colors";
const OPTION_SELECTED_CLASS = "bg-brand-500 text-on-accent";
const OPTION_IDLE_CLASS = "text-fg-secondary hover:bg-surface-active hover:text-fg";
const OPTION_DISABLED_CLASS = "cursor-not-allowed text-fg-subtle opacity-60";

/** 一行单选分段按钮：标注发送设置的方式 / 范围 / 目标，编辑器对比视图的并排 / 单栏。 */
export function SegmentedChoice<T extends string>({
  value,
  options,
  onChange,
  compact = false,
  ariaLabel,
}: SegmentedChoiceProps<T>) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={compact ? GROUP_COMPACT_CLASS : GROUP_CLASS}
    >
      {options.map((option) => {
        const selected = option.value === value;
        const stateClass = selected
          ? OPTION_SELECTED_CLASS
          : option.disabled
            ? OPTION_DISABLED_CLASS
            : OPTION_IDLE_CLASS;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={option.disabled}
            title={option.disabled ? option.disabledHint : undefined}
            onClick={() => onChange(option.value)}
            className={`${compact ? OPTION_COMPACT_CLASS : OPTION_CLASS} ${stateClass}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
