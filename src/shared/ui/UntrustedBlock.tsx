import type { ReactNode } from "react";
import { ShieldAlert } from "./icons";

const UNTRUSTED_FRAME_CLASS =
  "min-w-0 rounded-lg border border-dashed border-warning-border bg-chat-inset px-3 py-2";
const UNTRUSTED_HEAD_CLASS = "mb-1.5 flex items-center gap-1.5 text-micro font-medium text-warning";
const UNTRUSTED_HEAD_ICON_SIZE = 12;

/**
 * 不可信的外部原文框（0.4.7 Q4-A）：warning 色虚线框、嵌套底色，头部一行 warning 小字加盾牌图标。
 * 正文由调用方按纯文本传入（React 默认转义），这里不渲染 Markdown 和链接。
 */
export function UntrustedBlock({
  head,
  children,
  className,
  testId = "untrusted-block",
}: {
  /** 头部说明，如「来自外部平台的原文 · 未经核实」。 */
  head: ReactNode;
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <div className={`${UNTRUSTED_FRAME_CLASS} ${className ?? ""}`} data-testid={testId}>
      <div className={UNTRUSTED_HEAD_CLASS}>
        <ShieldAlert size={UNTRUSTED_HEAD_ICON_SIZE} aria-hidden />
        <span className="min-w-0">{head}</span>
      </div>
      <div className="min-w-0 whitespace-pre-wrap break-words text-caption text-fg-secondary">
        {children}
      </div>
    </div>
  );
}
