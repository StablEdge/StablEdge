import type { HTMLAttributes, ReactNode } from "react";

export interface EmptyStateProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  /** 图标（lucide 等），显示在标题上方。 */
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** 操作区（ActionButton 等）。 */
  action?: ReactNode;
}

/** 列表 / 面板的空态：居中的图标 + 标题 + 说明 + 可选操作。 */
export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
  ...props
}: EmptyStateProps) {
  return (
    <div
      {...props}
      className={`flex flex-col items-center justify-center gap-2 px-6 py-10 text-center ${className ?? ""}`}
    >
      {icon ? <div className="text-fg-subtle">{icon}</div> : null}
      <p className="text-body text-fg-muted">{title}</p>
      {description ? <p className="text-caption text-fg-subtle">{description}</p> : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}
