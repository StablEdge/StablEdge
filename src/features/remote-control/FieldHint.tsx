import { useState } from "react";
import { AlertCircle, type LucideIcon } from "../../shared/ui/icons";
import { DropdownShell } from "../../shared/ui/overlay/DropdownShell";

/**
 * 标题右侧的说明图标：悬停或聚焦时显示说明文字。
 *
 * 浮层挂在 body 上，账号详情弹窗的滚动区不会把它裁掉。
 */
export function FieldHint({ text, icon: Icon = AlertCircle }: { text: string; icon?: LucideIcon }) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownShell
      open={open}
      onOpenChange={setOpen}
      placement="top-start"
      offset={6}
      role="tooltip"
      className="max-w-xs rounded-md border border-line bg-surface px-2.5 py-2 text-caption leading-relaxed text-fg-secondary shadow-lg"
      trigger={({ ref, getReferenceProps }) => (
        <button
          type="button"
          ref={ref}
          {...getReferenceProps()}
          aria-label={text}
          onClick={(event) => {
            // 悬停提示不做点击开关：点一下就收起会让人以为它坏了。
            event.preventDefault();
            setOpen(true);
          }}
          onPointerEnter={() => setOpen(true)}
          onPointerLeave={() => setOpen(false)}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          className="inline-flex shrink-0 rounded text-fg-subtle transition-colors hover:text-fg-secondary focus-visible:text-fg-secondary"
        >
          <Icon size={13} />
        </button>
      )}
    >
      {text}
    </DropdownShell>
  );
}
