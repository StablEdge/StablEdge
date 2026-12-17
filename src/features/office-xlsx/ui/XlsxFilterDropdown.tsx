/**
 * autoFilter 列筛选下拉：列出该列数据区去重值，勾选决定可见行。
 * 无勾选变化语义：不存在 filter 键 = 全部可见；空集合 = 全部隐藏。
 */
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { DropdownShell } from "../../../shared/ui/overlay";

const MAX_FILTER_OPTIONS = 1000;

export function XlsxFilterDropdown({
  values,
  selected,
  anchor,
  onApply,
  onClose,
}: {
  values: string[];
  /** 当前允许值集合；null 表示该列未启用筛选（等价全选）。 */
  selected: Set<string> | null;
  anchor: { x: number; y: number };
  onApply: (allowed: Set<string> | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation("editor");
  const options = useMemo(() => values.slice(0, MAX_FILTER_OPTIONS), [values]);
  const [checked, setChecked] = useState<Set<string>>(() => new Set(selected ?? options));

  const toggle = (value: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(value)) next.delete(value);
      else next.add(value);
      return next;
    });
  };

  const apply = () => {
    onApply(checked.size >= options.length ? null : checked);
    onClose();
  };

  return (
    <DropdownShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pointerAnchor={{ x: anchor.x, y: anchor.y }}
      placement="bottom-start"
      offset={2}
      role="dialog"
      className="z-50 flex w-56 flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-lg"
    >
      <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-caption text-fg-secondary">
        <button
          type="button"
          className="rounded px-1.5 py-0.5 transition-colors hover:bg-surface-hover hover:text-fg"
          onClick={() => setChecked(new Set(options))}
        >
          {t("office.xlsx.filterAll")}
        </button>
        <button
          type="button"
          className="rounded px-1.5 py-0.5 transition-colors hover:bg-surface-hover hover:text-fg"
          onClick={() => setChecked(new Set())}
        >
          {t("office.xlsx.filterClear")}
        </button>
        <div className="flex-1" />
        <button
          type="button"
          className="rounded bg-brand-100 px-2 py-0.5 text-brand-700 transition-colors hover:bg-brand-200"
          onClick={apply}
        >
          {t("office.xlsx.filterApply")}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1 py-1">
        {options.map((value) => (
          <label
            key={value}
            className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-caption text-fg transition-colors hover:bg-surface-hover"
          >
            <input
              type="checkbox"
              checked={checked.has(value)}
              onChange={() => toggle(value)}
              className="accent-brand-600"
            />
            <span className="min-w-0 truncate">
              {value === "" ? t("office.xlsx.filterBlank") : value}
            </span>
          </label>
        ))}
      </div>
    </DropdownShell>
  );
}
