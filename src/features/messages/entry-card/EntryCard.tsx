/**
 * 待办、定时条目右侧详情的几块公用外观（界面稿 v2 第一部分）：抬头（标题 + 时间 · 来源）、
 * 卡片、带小标题的一段文字、按钮行。只管样子，不含数据和动作。
 *
 * 消息中心的待办、定时详情和定时工作流详情共用；放在消息中心目录外，StablEdge Me 剥掉消息中心后
 * 定时工作流详情照常可用（D12b F6）。消息中心原位置留转出。
 */
import type { ReactNode } from "react";
import { ActionButton } from "../../../shared/ui/ActionButton";
import { ACTION_BUTTON_VARIANT } from "../../../shared/ui/actionButtonConstants";
import {
  ENTRY_ACTION_ROW_CLASS,
  ENTRY_CARD_CLASS,
  ENTRY_FIELD_LABEL_CLASS,
  ENTRY_FIELD_TEXT_CLASS,
} from "./entryCardConstants";

/** 抬头第二行「时间 · 来源」之间的分隔符。 */
const SUB_SEPARATOR = " · ";

export function EntryDetailFrame({
  heading,
  time,
  source,
  children,
}: {
  heading: string;
  time: string | null;
  source: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="break-words text-body font-semibold text-fg">{heading}</h3>
        <div className="mt-0.5 text-micro text-fg-subtle">
          {time ? `${time}${SUB_SEPARATOR}${source}` : source}
        </div>
      </div>
      {children}
    </section>
  );
}

export function EntryCard({ children }: { children: ReactNode }) {
  return <article className={ENTRY_CARD_CLASS}>{children}</article>;
}

/** 带小标题的一段文字；没有内容时整段不画。 */
export function EntryField({ label, text }: { label: string; text: string | null | undefined }) {
  if (!text) return null;
  return (
    <div className="space-y-1">
      <div className={ENTRY_FIELD_LABEL_CLASS}>{label}</div>
      <p className={ENTRY_FIELD_TEXT_CLASS}>{text}</p>
    </div>
  );
}

export function EntryHint({ children }: { children: ReactNode }) {
  return <p className="text-caption text-fg-subtle">{children}</p>;
}

export function EntryActions({ children }: { children: ReactNode }) {
  return <div className={ENTRY_ACTION_ROW_CLASS}>{children}</div>;
}

/** 卡片上的一个按钮：`action` 写在 data-entry-action 上（测试、定位用）。 */
export function EntryButton({
  action,
  label,
  primary,
  busy,
  onClick,
}: {
  action: string;
  label: string;
  /** 这张卡的主操作（每张卡只有一个）。 */
  primary?: boolean;
  /** 提交中：按钮暂时点不了。 */
  busy?: boolean;
  onClick: () => void;
}) {
  return (
    <ActionButton
      data-entry-action={action}
      variant={primary ? ACTION_BUTTON_VARIANT.PRIMARY : ACTION_BUTTON_VARIANT.GHOST}
      disabled={busy}
      onClick={onClick}
    >
      {label}
    </ActionButton>
  );
}
