import type { ReactNode } from "react";

/** 设置页里一排三格的数字概览（数值在上、说明在下），自 SettingsRows.tsx 原样迁出。 */
export function SettingsStatsGrid({
  items,
}: {
  items: Array<{ value: ReactNode; label: ReactNode }>;
}) {
  return (
    <div className="grid grid-cols-3 gap-3 border-b border-chat-divider px-4 py-3.5">
      {items.map((item, index) => (
        <div
          key={index}
          className="rounded-chat-control bg-chat-inset px-3 py-2.5 text-center transition-colors duration-300"
        >
          <div className="text-subtitle font-semibold text-fg">{item.value}</div>
          <div className="text-caption text-fg-muted">{item.label}</div>
        </div>
      ))}
    </div>
  );
}
