import type { ReactNode } from "react";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_OVERLAY_Z_CLASS,
  CONTEXT_MENU_TAB_WIDTH_CLASS,
  ContextMenuShell,
} from "./overlay";

export type TabMenuEntry =
  | {
      key: string;
      label: string;
      icon?: ReactNode;
      /** 右侧灰字提示（快捷键 / 鼠标操作）。 */
      hint?: string;
      disabled?: boolean;
      onSelect: () => void;
    }
  | "divider";

export interface TabMenuAnchor {
  x: number;
  y: number;
}

const ITEM_CLASS =
  "flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-fg-secondary";

/** 去掉首尾与连续的分隔线：各分组按条件隐藏后不留空组。 */
function compactEntries(entries: TabMenuEntry[]): TabMenuEntry[] {
  const out: TabMenuEntry[] = [];
  for (const entry of entries) {
    if (entry === "divider" && (out.length === 0 || out[out.length - 1] === "divider")) continue;
    out.push(entry);
  }
  if (out[out.length - 1] === "divider") out.pop();
  return out;
}

/** 标签右键菜单（编辑区 / 对话区共用）：VS Code 式分组列表，左文案右提示。 */
export function TabContextMenu({
  anchor,
  entries,
  onClose,
  testId,
}: {
  anchor: TabMenuAnchor | null;
  entries: TabMenuEntry[];
  onClose: () => void;
  testId?: string;
}) {
  if (!anchor) return null;
  return (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pointerAnchor={anchor}
      boundaryPadding={8}
      className={`${CONTEXT_MENU_OVERLAY_Z_CLASS} ${CONTEXT_MENU_TAB_WIDTH_CLASS} max-h-[min(36rem,calc(100vh-16px))] !p-1`}
      floatingProps={testId ? { "data-testid": testId } : undefined}
    >
      {compactEntries(entries).map((entry, index) =>
        entry === "divider" ? (
          <div key={`divider-${index}`} className={CONTEXT_MENU_DIVIDER_CLASS} />
        ) : (
          <button
            key={entry.key}
            type="button"
            role="menuitem"
            disabled={entry.disabled}
            className={ITEM_CLASS}
            onClick={() => {
              onClose();
              entry.onSelect();
            }}
          >
            <span className="flex w-4 shrink-0 justify-center text-fg-muted">{entry.icon}</span>
            <span className="min-w-0 flex-1 truncate">{entry.label}</span>
            {entry.hint && (
              <span className="shrink-0 pl-4 text-caption text-fg-subtle">{entry.hint}</span>
            )}
          </button>
        ),
      )}
    </ContextMenuShell>
  );
}
