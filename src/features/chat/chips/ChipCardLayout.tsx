/**
 * 包裹悬停卡的统一版式（UIUX 稿第 3 节表格）：头部「类型标签 + 名字」→ 描述 → 注解标签 →
 * 键值信息 → 底部状态行（状态点 + 文案 + 右侧链接）。技能卡与能力卡共用。
 *
 * 只有状态点和右侧链接有颜色，类型标签统一灰底灰字（v3 unslop）。
 */
import type { MouseEvent } from "react";

export type ChipCardTone = "ok" | "warn" | "off";

export interface ChipCardRow {
  label: string;
  value: string;
}

export interface ChipCardFlag {
  label: string;
  danger?: boolean;
}

export interface ChipCardStatus {
  tone: ChipCardTone;
  text: string;
  /** 右侧链接（「在能力页查看 ›」/「去启用 ›」…）。 */
  action?: { label: string; onClick: () => void };
}

export interface ChipCardLayoutProps {
  kindLabel: string;
  name: string;
  /** CLI 与 MCP 工具名用等宽字。 */
  mono?: boolean;
  description?: string;
  flags?: readonly ChipCardFlag[];
  rows?: readonly ChipCardRow[];
  status: ChipCardStatus;
  testId?: string;
}

const CARD_HEADER_CLASS = "mb-1 flex min-w-0 items-center gap-2";
const CARD_KIND_CLASS =
  "inline-flex h-5 shrink-0 items-center rounded px-1.5 text-micro bg-chat-block text-fg-muted";
const CARD_NAME_CLASS = "min-w-0 truncate text-body font-medium text-fg";
const CARD_DESC_CLASS = "mb-1.5 mt-0.5 line-clamp-3 text-fg-secondary";
const CARD_FLAGS_CLASS = "mb-1.5 flex flex-wrap gap-1";
const CARD_FLAG_CLASS = "rounded px-1.5 text-micro bg-chat-block text-fg-muted";
const CARD_FLAG_DANGER_CLASS = "rounded px-1.5 text-micro bg-danger-soft text-danger";
/** 键值区：64px 标签列（4rem），行距 2 / 列距 8。 */
const CARD_ROWS_CLASS =
  "grid grid-cols-[4rem_minmax(0,1fr)] gap-x-2 gap-y-0.5 text-micro text-fg-muted";
const CARD_ROW_LABEL_CLASS = "text-fg-subtle";
const CARD_ROW_VALUE_CLASS = "min-w-0 truncate";
const CARD_STATUS_CLASS =
  "mt-2 flex items-center gap-2 border-t border-chat-divider pt-2 text-micro text-fg-muted";
const CARD_DOT_BASE_CLASS = "size-1.5 shrink-0 rounded-full";
const CARD_DOT_CLASS: Record<ChipCardTone, string> = {
  ok: `${CARD_DOT_BASE_CLASS} bg-success`,
  warn: `${CARD_DOT_BASE_CLASS} bg-warning`,
  off: `${CARD_DOT_BASE_CLASS} bg-fg-subtle`,
};
const CARD_STATUS_TEXT_CLASS = "min-w-0 truncate";
const CARD_ACTION_CLASS =
  "ml-auto shrink-0 rounded px-1 text-chat-selected-fg transition-colors duration-100 hover:bg-chat-block";
/** 链接文案后的箭头。 */
export const CHIP_CARD_ACTION_ARROW = " ›";

export function ChipCardLayout({
  kindLabel,
  name,
  mono = false,
  description,
  flags = [],
  rows = [],
  status,
  testId,
}: ChipCardLayoutProps) {
  const runAction = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    status.action?.onClick();
  };
  return (
    <div data-testid={testId}>
      <div className={CARD_HEADER_CLASS}>
        <span className={CARD_KIND_CLASS}>{kindLabel}</span>
        <span className={`${CARD_NAME_CLASS} ${mono ? "font-mono" : ""}`} title={name}>
          {name}
        </span>
      </div>
      {description && <p className={CARD_DESC_CLASS}>{description}</p>}
      {flags.length > 0 && (
        <div className={CARD_FLAGS_CLASS}>
          {flags.map((flag) => (
            <span
              key={flag.label}
              className={flag.danger ? CARD_FLAG_DANGER_CLASS : CARD_FLAG_CLASS}
            >
              {flag.label}
            </span>
          ))}
        </div>
      )}
      {rows.length > 0 && (
        <div className={CARD_ROWS_CLASS}>
          {rows.map((row) => (
            <div key={row.label} className="contents">
              <span className={CARD_ROW_LABEL_CLASS}>{row.label}</span>
              <span className={CARD_ROW_VALUE_CLASS} title={row.value}>
                {row.value}
              </span>
            </div>
          ))}
        </div>
      )}
      <div className={CARD_STATUS_CLASS} data-tone={status.tone}>
        <span className={CARD_DOT_CLASS[status.tone]} aria-hidden />
        <span className={CARD_STATUS_TEXT_CLASS}>{status.text}</span>
        {status.action && (
          <button type="button" className={CARD_ACTION_CLASS} onClick={runAction}>
            {status.action.label}
            {CHIP_CARD_ACTION_ARROW}
          </button>
        )}
      </div>
    </div>
  );
}
