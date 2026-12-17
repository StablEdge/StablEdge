import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode } from "react";
import { ICON_SLOT, SlotIcon } from "./icons";
import {
  PAGE_BADGE_CLASS,
  PAGE_CHIP_ACTIVE_CLASS,
  PAGE_CHIP_BASE_CLASS,
  PAGE_CHIP_IDLE_CLASS,
  PAGE_CHIPS_CLASS,
  PAGE_COUNT_CLASS,
  PAGE_HEADER_ACTIONS_CLASS,
  PAGE_HEADER_BAR_CLASS,
  PAGE_HEADER_DIVIDER_CLASS,
  PAGE_HEADER_SMALL_ICON_SIZE,
  PAGE_HEADER_TITLE_CLASS,
  PAGE_ICON_BUTTON_CLASS,
  PAGE_PANEL_CHIP_ACTIVE_CLASS,
  PAGE_PANEL_CHIP_IDLE_CLASS,
  PAGE_PANEL_CHIPS_CLASS,
  PAGE_PRIMARY_BUTTON_CLASS,
  PAGE_SEARCH_CLASS,
  PAGE_SEARCH_ICON_CLASS,
  PAGE_SEARCH_INPUT_CLASS,
  PAGE_SEGMENT_ACTIVE_CLASS,
  PAGE_SEGMENT_BASE_CLASS,
  PAGE_SEGMENT_IDLE_CLASS,
  PAGE_SEGMENTED_CLASS,
  PAGE_TOOLBAR_CLASS,
} from "./pageHeaderStyles";
import { PAGE_INTRO_TARGET, pageHeaderTabIntroTarget } from "./pageIntroAnchors";

export interface PageOption<T extends string> {
  id: T;
  label: ReactNode;
}

export interface PageHeaderTabs<T extends string> {
  items: readonly PageOption<T>[];
  value: T;
  onChange: (id: T) => void;
}

export interface PageHeaderProps<T extends string> {
  title: string;
  /** 一句话说明：不常驻，悬停标题时显示。 */
  description?: string;
  badge?: ReactNode;
  /** 子页切换，只有一层；更细的分类放进第二行做筛选。 */
  tabs?: PageHeaderTabs<T>;
  /** 次操作（PageIconButton）在前，唯一主操作（PagePrimaryButton）在最右。 */
  actions?: ReactNode;
  /** 第二行：搜索、筛选、计数。 */
  toolbar?: ReactNode;
}

/**
 * 一级页面统一顶部。各页面只填槽位，缺的槽位留空，不另起样式——这样五个页面的
 * 标题、子页、操作永远在同一位置。
 */
export function PageHeader<T extends string>({
  title,
  description,
  badge,
  tabs,
  actions,
  toolbar,
}: PageHeaderProps<T>) {
  return (
    <>
      <header className={`sd-system-ui ${PAGE_HEADER_BAR_CLASS}`}>
        <h2 className={PAGE_HEADER_TITLE_CLASS} title={description}>
          {title}
        </h2>
        {badge ? <span className={PAGE_BADGE_CLASS}>{badge}</span> : null}
        {tabs ? (
          <>
            <span aria-hidden className={PAGE_HEADER_DIVIDER_CLASS} />
            <PageSegmented {...tabs} introAnchors />
          </>
        ) : null}
        {actions ? (
          <div
            className={PAGE_HEADER_ACTIONS_CLASS}
            data-usage-intro-target={PAGE_INTRO_TARGET.ACTIONS}
          >
            {actions}
          </div>
        ) : null}
      </header>
      {toolbar ? (
        <div
          className={`sd-system-ui ${PAGE_TOOLBAR_CLASS}`}
          data-usage-intro-target={PAGE_INTRO_TARGET.TOOLBAR}
        >
          {toolbar}
        </div>
      ) : null}
    </>
  );
}

/** 子页分段控件（role=tab）。`introAnchors`：挂页面导览锚点，只有 `PageHeader` 里的那一组挂。 */
export function PageSegmented<T extends string>({
  items,
  value,
  onChange,
  introAnchors = false,
}: PageHeaderTabs<T> & { introAnchors?: boolean }) {
  return (
    <div
      role="tablist"
      className={PAGE_SEGMENTED_CLASS}
      data-usage-intro-target={introAnchors ? PAGE_INTRO_TARGET.TABS : undefined}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          data-usage-intro-target={introAnchors ? pageHeaderTabIntroTarget(item.id) : undefined}
          aria-selected={item.id === value}
          onClick={() => onChange(item.id)}
          className={`${PAGE_SEGMENT_BASE_CLASS} ${
            item.id === value ? PAGE_SEGMENT_ACTIVE_CLASS : PAGE_SEGMENT_IDLE_CLASS
          }`}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/** chip 放在哪里：顶栏横排不换行（bar），筛选弹层里整块换行、选中态更显眼（panel，11-23）。 */
export type PageChipsVariant = "bar" | "panel";

const CHIP_VARIANT_CLASS: Record<PageChipsVariant, { row: string; on: string; off: string }> = {
  bar: { row: PAGE_CHIPS_CLASS, on: PAGE_CHIP_ACTIVE_CLASS, off: PAGE_CHIP_IDLE_CLASS },
  panel: {
    row: PAGE_PANEL_CHIPS_CLASS,
    on: PAGE_PANEL_CHIP_ACTIVE_CLASS,
    off: PAGE_PANEL_CHIP_IDLE_CLASS,
  },
};

/** 筛选 chip：单选。 */
export function PageFilterChips<T extends string>({
  items,
  value,
  onChange,
  label,
  variant = "bar",
}: PageHeaderTabs<T> & { label?: string; variant?: PageChipsVariant }) {
  const style = CHIP_VARIANT_CLASS[variant];
  return (
    <div role="group" aria-label={label} className={style.row}>
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={item.id === value}
          onClick={() => onChange(item.id)}
          className={`${PAGE_CHIP_BASE_CLASS} ${item.id === value ? style.on : style.off}`}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

export function PageToolbarDivider() {
  return <span aria-hidden className={PAGE_HEADER_DIVIDER_CLASS} />;
}

export function PageCount({ children }: { children: ReactNode }) {
  return <span className={PAGE_COUNT_CLASS}>{children}</span>;
}

export function PageSearchInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, "className">) {
  return (
    <div className={PAGE_SEARCH_CLASS}>
      <SlotIcon
        slot={ICON_SLOT.PAGE_SEARCH}
        size={PAGE_HEADER_SMALL_ICON_SIZE}
        className={PAGE_SEARCH_ICON_CLASS}
      />
      <input type="text" {...props} className={PAGE_SEARCH_INPUT_CLASS} />
    </div>
  );
}

export function PagePrimaryButton({
  className = "",
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} {...props} className={`${PAGE_PRIMARY_BUTTON_CLASS} ${className}`} />;
}

/** 次操作：只有图标，label 同时作为悬停提示和无障碍名称。 */
export function PageIconButton({
  label,
  type = "button",
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "aria-label"> & { label: string }) {
  return (
    <button
      type={type}
      title={label}
      aria-label={label}
      {...props}
      className={PAGE_ICON_BUTTON_CLASS}
    />
  );
}
