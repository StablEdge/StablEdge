import type { ReactNode } from "react";

/** 分类徽标（档位、范围这类“是哪一种”），与表达运行状态的 StatusTag 区分：无圆点、用语义色。 */
export type ToneTagTone = "info" | "success" | "warning" | "danger" | "neutral";

const TONE_TAG_BASE_CLASS =
  "inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-chat-tag px-1.5 text-micro font-medium leading-none";

const TONE_TAG_TONE_CLASS: Record<ToneTagTone, string> = {
  info: "bg-info-soft text-info",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  neutral: "bg-chat-status-off-soft text-chat-status-off",
};

export function ToneTag({
  tone,
  children,
  className,
  title,
}: {
  tone: ToneTagTone;
  children: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      data-tone={tone}
      title={title}
      className={`${TONE_TAG_BASE_CLASS} ${TONE_TAG_TONE_CLASS[tone]} ${className ?? ""}`}
    >
      {children}
    </span>
  );
}
