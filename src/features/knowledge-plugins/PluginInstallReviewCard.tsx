import type { ReactNode } from "react";

export interface PluginInstallReviewCardProps {
  title: string;
  children: ReactNode;
}

/**
 * 安装审阅框正文里的一张分组卡片（权限分组、联网范围、受信任 Worker、后台触发器、凭据）。
 * 只有一层细描边：正文本身已不再套框，卡片之间由父级留 8px。
 */
export function PluginInstallReviewCard({ title, children }: PluginInstallReviewCardProps) {
  return (
    <section aria-label={title} className="rounded-xl border border-line p-3 text-caption">
      <p className="mb-2 text-fg-muted">{title}</p>
      {children}
    </section>
  );
}
