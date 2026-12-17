/**
 * 一级页顶栏的收起式搜索：平时只有一个放大镜，点了才展开成横条胶囊（与对话里的
 * 查找胶囊同一套外观：圆角胶囊、内嵌放大镜、无框输入、右端 ×）。
 *
 * 有关键词时保持展开；关键词清空且失焦、或按 Esc / 点 × 时收回放大镜（Esc / × 同时清空）。
 */
import { ICON_SLOT, SlotIcon } from "./icons";
import { useEffect, useRef, useState } from "react";
import { FIELD_BARE_INPUT_CLASS, ICON_BUTTON_CLASS } from "./fieldControlStyles";
import { PAGE_HEADER_ICON_SIZE, PAGE_ICON_BUTTON_CLASS } from "./pageHeaderStyles";

const CAPSULE_CLASS =
  "flex h-8 w-60 shrink-0 items-center gap-1 rounded-full border border-line bg-surface-elevated pl-2.5 pr-1";

export interface PageSearchToggleProps {
  value: string;
  onChange: (next: string) => void;
  /** 放大镜按钮与输入框共用的无障碍名称，也作占位文字。 */
  label: string;
  /** 关闭按钮的无障碍名称。 */
  closeLabel: string;
  maxLength?: number;
}

export function PageSearchToggle({
  value,
  onChange,
  label,
  closeLabel,
  maxLength,
}: PageSearchToggleProps) {
  const [open, setOpen] = useState(value.length > 0);
  const inputRef = useRef<HTMLInputElement>(null);
  const expanded = open || value.length > 0;

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  if (!expanded) {
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-expanded={false}
        onClick={() => setOpen(true)}
        className={PAGE_ICON_BUTTON_CLASS}
      >
        <SlotIcon slot={ICON_SLOT.PAGE_SEARCH} size={PAGE_HEADER_ICON_SIZE} aria-hidden />
      </button>
    );
  }

  const close = () => {
    onChange("");
    setOpen(false);
  };
  return (
    <div role="search" className={CAPSULE_CLASS}>
      <SlotIcon
        slot={ICON_SLOT.PAGE_SEARCH}
        size={PAGE_HEADER_ICON_SIZE}
        aria-hidden
        className="shrink-0 text-fg-muted"
      />
      <input
        ref={inputRef}
        type="text"
        value={value}
        maxLength={maxLength}
        placeholder={label}
        aria-label={label}
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => {
          if (value.length === 0) setOpen(false);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          close();
        }}
        className={`${FIELD_BARE_INPUT_CLASS} placeholder:text-fg-subtle`}
      />
      <button
        type="button"
        aria-label={closeLabel}
        title={closeLabel}
        // 先于输入框失焦触发，避免失焦先把胶囊收掉吞了这次点击。
        onMouseDown={(event) => event.preventDefault()}
        onClick={close}
        className={`${ICON_BUTTON_CLASS} shrink-0 rounded-full`}
      >
        <SlotIcon slot={ICON_SLOT.PAGE_SEARCH_CLEAR} size={PAGE_HEADER_ICON_SIZE} aria-hidden />
      </button>
    </div>
  );
}
