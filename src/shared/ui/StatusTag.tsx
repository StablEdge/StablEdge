import type { ReactNode } from "react";
import {
  STATUS_DOT_BASE_CLASS,
  STATUS_DOT_TONE_CLASS,
  STATUS_TEXT_TONE_CLASS,
  type StatusTagTone,
} from "./statusDot";

/** 对话里有状态的对象（工具、终端、子任务、审批卡）统一用文字标签表达状态，不只靠图标。 */
export type { StatusTagTone };

const STATUS_TAG_BASE_CLASS =
  "inline-flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-chat-tag px-1.5 text-micro font-medium leading-none tabular-nums";

const STATUS_TAG_SOFT_CLASS: Record<StatusTagTone, string> = {
  run: "bg-chat-status-run-soft",
  wait: "bg-chat-status-wait-soft",
  ok: "bg-chat-status-ok-soft",
  bad: "bg-chat-status-bad-soft",
  off: "bg-chat-status-off-soft",
};

export function StatusTag({
  tone,
  children,
  className,
  title,
}: {
  tone: StatusTagTone;
  children: ReactNode;
  className?: string;
  /** 悬停补充说明（如复核意见、降级原因）。 */
  title?: string;
}) {
  return (
    <span
      data-status-tone={tone}
      title={title}
      className={`${STATUS_TAG_BASE_CLASS} ${STATUS_TAG_SOFT_CLASS[tone]} ${STATUS_TEXT_TONE_CLASS[tone]} ${className ?? ""}`}
    >
      <span aria-hidden className={`${STATUS_DOT_BASE_CLASS} ${STATUS_DOT_TONE_CLASS[tone]}`} />
      {children}
    </span>
  );
}
