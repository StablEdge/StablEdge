import type { ReactNode } from "react";

/**
 * 插件详情各节共用的版式：节标题 + 圆角描边卡片，卡片里一行一条，行间分隔线。
 * 圆角、内边距与「允许插件操作这台电脑」授权弹窗一致（rounded-xl、px-4 py-3）。
 */
export function DetailSection({
  title,
  testId,
  children,
}: {
  title: string;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2" data-testid={testId}>
      <h3 className="text-caption font-medium text-fg-muted">{title}</h3>
      {children}
    </section>
  );
}

export function DetailCard({ children }: { children: ReactNode }) {
  return (
    <div className="divide-y divide-line rounded-xl border border-line bg-surface-elevated">
      {children}
    </div>
  );
}

/** 卡片里的一行：左边标题和一句说明，右边放开关或按钮。 */
export function DetailRow({
  title,
  hint,
  trailing,
  testId,
}: {
  title: ReactNode;
  hint?: ReactNode;
  trailing?: ReactNode;
  testId?: string;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-3" data-testid={testId}>
      <div className="min-w-0 flex-1">
        <div className="text-body text-fg">{title}</div>
        {hint && <div className="mt-0.5 text-caption text-fg-muted">{hint}</div>}
      </div>
      {trailing && <div className="flex shrink-0 items-center gap-2">{trailing}</div>}
    </div>
  );
}

/** 卡片里的说明或报错，与行同样的内边距。 */
export function DetailNote({
  tone = "muted",
  children,
}: {
  tone?: "muted" | "danger";
  children: ReactNode;
}) {
  return (
    <p
      className={`break-words px-4 py-3 text-caption ${
        tone === "danger" ? "text-danger" : "text-fg-muted"
      }`}
    >
      {children}
    </p>
  );
}
