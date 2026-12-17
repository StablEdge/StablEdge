import type { HTMLAttributes, ReactNode, Ref } from "react";

export type InlineAlertTone = "info" | "infoSoft" | "success" | "warning" | "danger" | "neutral";

const TONE_CLASS: Record<InlineAlertTone, string> = {
  neutral: "border-line bg-surface-elevated text-fg-muted",
  info: "border-info-border bg-info-soft text-info",
  /** 淡蓝底、不描边、正文色：模型下架 / 模型失败这类提示（P-017 B3，用户不要边框）。 */
  infoSoft: "border-transparent bg-info-soft text-fg",
  success: "border-success-border bg-success-soft text-success",
  warning: "border-warning-border bg-warning-soft text-warning",
  danger: "border-danger-border bg-danger-soft text-danger",
};

export function InlineAlert({
  tone,
  icon,
  actions,
  children,
  className,
  ...props
}: {
  tone: InlineAlertTone;
  icon?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  /** React 19 把 ref 当普通 prop 传进来，随 `...props` 落到根 div。 */
  ref?: Ref<HTMLDivElement>;
} & Omit<HTMLAttributes<HTMLDivElement>, "color">) {
  return (
    <div
      className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-caption ${TONE_CLASS[tone]} ${
        className ?? ""
      }`}
      {...props}
    >
      {icon ? <span className="mt-0.5 shrink-0">{icon}</span> : null}
      <div className="min-w-0 flex-1">{children}</div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  );
}
