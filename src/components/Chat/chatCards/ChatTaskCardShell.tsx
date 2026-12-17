import type { ReactNode } from "react";
import {
  CHAT_BLOCK_CLASS,
  CHAT_BLOCK_DIVIDER_CLASS,
  CHAT_BLOCK_FOOTER_PAD_CLASS,
  CHAT_BLOCK_HEADER_PAD_CLASS,
  CHAT_BLOCK_HEADER_SOLO_PAD_CLASS,
} from "../../../features/chat/surface/chatSurfaceStyles";

/** 雾块外壳：不描边、不投影，层次只靠底色。失败等状态由标题里的 StatusTag 表达。 */
export function ChatTaskCardShell({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`${CHAT_BLOCK_CLASS} ${className ?? ""}`}>{children}</div>;
}

export function ChatTaskCardHeader({
  icon,
  title,
  meta,
  trailing,
  description,
  onToggle,
  expanded,
  divided = false,
  titleClassName,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  trailing?: ReactNode;
  description?: ReactNode;
  onToggle?: () => void;
  expanded?: boolean;
  divided?: boolean;
  titleClassName?: string;
  className?: string;
}) {
  const content = (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          {icon ? <span className="shrink-0">{icon}</span> : null}
          <span className={titleClassName ?? "text-caption font-medium text-fg-secondary"}>
            {title}
          </span>
          {meta ? <span className="text-caption text-fg-muted">{meta}</span> : null}
        </div>
        {trailing ? <div className="flex shrink-0 items-center gap-2">{trailing}</div> : null}
      </div>
      {description ? <div className="mt-1.5 text-body text-fg-muted">{description}</div> : null}
    </>
  );
  const headerClassName = `${
    divided
      ? `border-b ${CHAT_BLOCK_DIVIDER_CLASS} ${CHAT_BLOCK_HEADER_SOLO_PAD_CLASS}`
      : CHAT_BLOCK_HEADER_PAD_CLASS
  } ${className ?? ""}`;

  if (onToggle) {
    return (
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className={`w-full text-left transition-colors hover:bg-chat-hover ${headerClassName}`}
      >
        {content}
      </button>
    );
  }

  return <div className={headerClassName}>{content}</div>;
}

export function ChatTaskCardProgress({
  value,
  complete = false,
}: {
  value: number;
  complete?: boolean;
}) {
  return (
    <div className="h-0.5 bg-chat-divider">
      <div
        className={`h-full transition-all duration-500 ease-out ${
          complete ? "bg-fg-muted" : "bg-brand"
        }`}
        style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
      />
    </div>
  );
}

export function ChatTaskCardFooter({
  children,
  padded = true,
  className,
}: {
  children: ReactNode;
  padded?: boolean;
  className?: string;
}) {
  return (
    <div
      className={`border-t ${CHAT_BLOCK_DIVIDER_CLASS} ${padded ? CHAT_BLOCK_FOOTER_PAD_CLASS : ""} ${
        className ?? ""
      }`}
    >
      {children}
    </div>
  );
}
