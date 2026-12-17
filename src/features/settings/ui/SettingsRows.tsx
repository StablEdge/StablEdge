import { useState } from "react";
import { ChevronDown } from "../../../shared/ui/icons";
import type { ReactNode } from "react";
import { DropdownShell } from "../../../shared/ui/overlay";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { Switch } from "../../../shared/ui/Switch";
import {
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_OPTION_SELECTED,
  CHAT_DROPDOWN_PANEL,
} from "../../../components/Chat/dropdownStyles";
import {
  SETTINGS_ACTION_BUTTON_CLASS,
  SETTINGS_CONTROL_WIDTH,
  SETTINGS_INLINE_ACTION_BUTTON_CLASS,
  SETTINGS_FIELD_CONTROL_CLASS,
  SETTINGS_LIST_CLASS,
  SETTINGS_TAB_CLASS,
} from "./settingsStyles";
import type { TransientTone } from "./useTransientMessage";
import { useNumberDraft } from "./useNumberDraft";

export function SettingsTabLayout({ children }: { children: ReactNode }) {
  return <div className={SETTINGS_TAB_CLASS}>{children}</div>;
}

/** 一次性状态提示位（空时不占位；V7 成功闪灰字、错误红字）；配合 useTransientMessage 传 tone。 */
export function SettingsStatusLine({
  message,
  tone = "success",
}: {
  message: string | null;
  tone?: TransientTone;
}) {
  if (!message) return null;
  if (tone === "error") {
    return (
      <InlineAlert tone="danger" role="alert" data-testid="settings-status-error">
        {message}
      </InlineAlert>
    );
  }
  return (
    <div
      className="px-1 text-caption text-fg-subtle"
      aria-live="polite"
      data-testid="settings-status-success"
    >
      {message}
    </div>
  );
}

export function SettingsSection({
  title,
  icon,
  description,
  children,
}: {
  title?: ReactNode;
  icon?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3">
      {/* 标题等于页名或只有一行时不传 title（12-01 设置页约定）；说明照样单独显示。 */}
      {title || description ? (
        <div className="space-y-1">
          {title ? (
            <h3 className="flex items-center gap-2 text-body font-medium text-fg-secondary">
              {icon}
              {title}
            </h3>
          ) : null}
          {description ? <p className="text-caption text-fg-muted">{description}</p> : null}
        </div>
      ) : null}
      <div className={SETTINGS_LIST_CLASS}>{children}</div>
    </section>
  );
}

function SettingsRowShell({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex items-center justify-between gap-4 px-4 py-3.5 ${className}`}>
      {children}
    </div>
  );
}

export function SettingsRowLabel({
  title,
  description,
  hint,
}: {
  title: ReactNode;
  description?: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div className="min-w-0 flex-1">
      <div className="text-body font-medium text-fg">{title}</div>
      {description ? <p className="mt-0.5 text-caption text-fg-muted">{description}</p> : null}
      {hint ? <p className="mt-1 text-caption text-fg-subtle">{hint}</p> : null}
    </div>
  );
}

/** 右侧控件统一宽度槽位（下拉 / 级联 / 按钮）。 */
function SettingsControlSlot({ children }: { children: ReactNode }) {
  return <div className={`relative shrink-0 ${SETTINGS_CONTROL_WIDTH}`}>{children}</div>;
}

export interface SettingsOption<T extends string> {
  value: T;
  label: string;
  /** 跟在名字后面的类型标记，例如自定义字体的「自定义」。 */
  badge?: string;
  /** 名字用这个字体栈渲染，字体列表靠它显示各自的字形。 */
  fontFamily?: string;
}

function SettingsOptionContent<T extends string>({ option }: { option: SettingsOption<T> }) {
  return (
    <>
      <span
        className="min-w-0 flex-1 truncate text-left"
        style={option.fontFamily ? { fontFamily: option.fontFamily } : undefined}
      >
        {option.label}
      </span>
      {option.badge ? (
        <span className="shrink-0 rounded-chat-tag bg-chat-inset px-1.5 text-caption font-normal text-fg-muted">
          {option.badge}
        </span>
      ) : null}
    </>
  );
}

/** 字段型下拉：宽度跟随外层容器，可脱离设置行单独使用（表单、弹窗）。 */
export function SettingsDropdown<T extends string>({
  value,
  options,
  onChange,
  disabled,
  ariaLabel,
}: {
  value: T;
  options: Array<SettingsOption<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const selected = options.find((opt) => opt.value === value);

  return (
    <DropdownShell
      open={open}
      onOpenChange={setOpen}
      matchTriggerWidth
      className={`max-h-60 overflow-y-auto ${CHAT_DROPDOWN_PANEL}`}
      style={{ maxHeight: "min(15rem, var(--overlay-available-height))" }}
      trigger={({ ref, getReferenceProps }) => (
        <button
          {...getReferenceProps()}
          ref={ref}
          type="button"
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={ariaLabel}
          className={`${SETTINGS_FIELD_CONTROL_CLASS} w-full`}
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-fg">
            <SettingsOptionContent option={selected ?? { value, label: value }} />
          </span>
          <ChevronDown
            size={14}
            className={`shrink-0 text-fg-muted transition-transform duration-300 ${open ? "rotate-180" : ""}`}
          />
        </button>
      )}
    >
      {options.map((opt) => {
        const isSelected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="option"
            aria-selected={isSelected}
            onClick={() => {
              onChange(opt.value);
              setOpen(false);
            }}
            className={`${CHAT_DROPDOWN_OPTION} ${
              isSelected ? CHAT_DROPDOWN_OPTION_SELECTED : CHAT_DROPDOWN_OPTION_HOVER
            }`}
          >
            <SettingsOptionContent option={opt} />
          </button>
        );
      })}
    </DropdownShell>
  );
}

function SettingsDropdownSelect<T extends string>(props: {
  value: T;
  options: Array<SettingsOption<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <SettingsControlSlot>
      <SettingsDropdown {...props} />
    </SettingsControlSlot>
  );
}

/**
 * `inline`：按钮直接摆在自定义 flex 行里（同行还有说明文字）时必须开启，
 * 否则默认样式的 `w-full` 会把同行文字挤到 0 宽。放在 `SettingsControlRow`
 * 的固定槽位里则保持默认。
 */
export function SettingsActionButton({
  children,
  onClick,
  disabled,
  className,
  inline,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
  inline?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={
        className ?? (inline ? SETTINGS_INLINE_ACTION_BUTTON_CLASS : SETTINGS_ACTION_BUTTON_CLASS)
      }
    >
      {children}
    </button>
  );
}

/** `title` 不是纯文本（如带提示图标）时，用 `ariaLabel` 给开关一个可读名。 */
export function SettingsToggleRow({
  title,
  description,
  checked,
  onChange,
  disabled,
  ariaLabel,
}: {
  title: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  return (
    <SettingsRowShell>
      <SettingsRowLabel title={title} description={description} />
      <SettingsControlSlot>
        <div className="flex justify-end">
          <Switch
            checked={checked}
            onChange={onChange}
            disabled={disabled}
            ariaLabel={ariaLabel ?? (typeof title === "string" ? title : "toggle")}
          />
        </div>
      </SettingsControlSlot>
    </SettingsRowShell>
  );
}

export function SettingsSelectRow<T extends string>({
  title,
  description,
  hint,
  value,
  options,
  onChange,
  disabled,
  ariaLabel,
  trailing,
}: {
  title: ReactNode;
  description?: ReactNode;
  hint?: ReactNode;
  value: T;
  options: Array<SettingsOption<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
  ariaLabel?: string;
  trailing?: ReactNode;
}) {
  return (
    <SettingsRowShell>
      <SettingsRowLabel title={title} description={description} hint={hint} />
      <div className="flex shrink-0 items-center gap-1.5">
        <SettingsDropdownSelect
          value={value}
          options={options}
          onChange={onChange}
          disabled={disabled}
          ariaLabel={ariaLabel}
        />
        {trailing}
      </div>
    </SettingsRowShell>
  );
}

export function SettingsControlRow({
  title,
  description,
  hint,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <SettingsRowShell>
      <SettingsRowLabel title={title} description={description} hint={hint} />
      <SettingsControlSlot>{children}</SettingsControlSlot>
    </SettingsRowShell>
  );
}

/** 整数输入行（X2：停顿后即时生效，失焦 / 回车夹取提交），口径见 `useNumberDraft`。 */
export function SettingsNumberRow({
  title,
  description,
  value,
  min,
  max,
  disabled,
  onCommit,
}: {
  title: ReactNode;
  description?: ReactNode;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  const { draft, change, commit } = useNumberDraft({ value, min, max, onCommit });
  const ariaLabel = typeof title === "string" ? title : "number";

  return (
    <SettingsRowShell>
      <SettingsRowLabel title={title} description={description} />
      <SettingsControlSlot>
        <input
          type="number"
          inputMode="numeric"
          aria-label={ariaLabel}
          min={min}
          max={max}
          value={draft}
          disabled={disabled}
          onChange={(e) => change(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          className={`w-full ${SETTINGS_FIELD_CONTROL_CLASS}`}
        />
      </SettingsControlSlot>
    </SettingsRowShell>
  );
}

export function SettingsInfoRow({ label, value }: { label: ReactNode; value: ReactNode }) {
  return (
    <SettingsRowShell>
      <SettingsRowLabel title={label} />
      <span className={`truncate text-right font-mono text-body text-fg ${SETTINGS_CONTROL_WIDTH}`}>
        {value}
      </span>
    </SettingsRowShell>
  );
}

export function SettingsStatsGrid({
  items,
}: {
  items: Array<{ value: ReactNode; label: ReactNode }>;
}) {
  return (
    <div className="grid grid-cols-3 gap-3 border-b border-chat-divider px-4 py-3.5">
      {items.map((item, index) => (
        <div
          key={index}
          className="rounded-chat-control bg-chat-inset px-3 py-2.5 text-center transition-colors duration-300"
        >
          <div className="text-subtitle font-semibold text-fg">{item.value}</div>
          <div className="text-caption text-fg-muted">{item.label}</div>
        </div>
      ))}
    </div>
  );
}
