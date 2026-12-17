import type { ReactNode } from "react";

/** 专注栏下方设置块里的开关与行（终端触发、远程投送共用）。 */
export function Switch({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-4 w-7 shrink-0 rounded-full ${checked ? "bg-brand-500" : "bg-surface-active"}`}
    >
      <span
        aria-hidden
        className={`absolute left-0.5 top-0.5 h-3 w-3 rounded-full bg-switch-thumb shadow-sm ${
          checked ? "translate-x-3" : "translate-x-0"
        }`}
      />
    </button>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="w-16 shrink-0 text-fg-muted">{label}</span>
      {children}
    </div>
  );
}

export const SETTINGS_CARD =
  "flex flex-col gap-1.5 rounded-lg border border-line bg-surface-elevated px-2.5 py-2 text-caption";
