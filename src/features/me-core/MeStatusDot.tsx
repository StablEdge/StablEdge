import type { ReactNode } from "react";

/**
 * Me 配置页的状态写法（用户 12-13「五颜六色」）：正常不标；出问题时只用 6px 圆点 + 灰字。
 * 红点只给真错误，其它（待确认、已停用）用灰点。不用彩色文字、彩色标签和描边。
 */
export const ME_DOT_TONE = {
  ERROR: "error",
  MUTED: "muted",
} as const;
export type MeDotTone = (typeof ME_DOT_TONE)[keyof typeof ME_DOT_TONE];

const DOT_CLASS: Record<MeDotTone, string> = {
  [ME_DOT_TONE.ERROR]: "bg-danger",
  [ME_DOT_TONE.MUTED]: "bg-fg-subtle",
};

export function MeStatusDot({
  tone,
  children,
  className = "",
  role,
}: {
  tone: MeDotTone;
  children: ReactNode;
  className?: string;
  role?: "alert" | "status" | "note";
}) {
  return (
    <span
      className={`inline-flex items-baseline gap-1.5 text-caption font-normal text-fg-secondary ${className}`}
      role={role}
      data-tone={tone}
    >
      <span
        aria-hidden
        className={`inline-block h-1.5 w-1.5 shrink-0 -translate-y-px rounded-full ${DOT_CLASS[tone]}`}
      />
      <span className="min-w-0">{children}</span>
    </span>
  );
}
