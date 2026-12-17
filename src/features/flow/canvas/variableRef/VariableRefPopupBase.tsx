import { useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { DropdownShell } from "../../../../shared/ui/overlay/DropdownShell";
import type { DataType } from "../../../../types/workflow";
import { isReferenceable } from "../../nodes/defs/dataType";
import type { VariableRefOption } from "./collectUpstream";

// 全覆盖映射：新增 DataType 时编译报错，避免新类型静默退化成灰色兜底。
const TYPE_COLORS: Record<DataType, string> = {
  text: "bg-blue-100 text-info dark:bg-blue-900/40",
  number: "bg-sky-100 text-info dark:bg-sky-900/40",
  boolean: "bg-cyan-100 text-cyan-700 dark:bg-cyan-900/40 dark:text-cyan-300",
  object: "bg-purple-100 text-info dark:bg-purple-900/40",
  image: "bg-green-100 text-success dark:bg-green-900/40",
  video: "bg-orange-100 text-orange-700 dark:bg-orange-900/40 dark:text-orange-300",
  audio: "bg-pink-100 text-pink-700 dark:bg-pink-900/40 dark:text-pink-300",
  file: "bg-teal-100 text-teal-700 dark:bg-teal-900/40 dark:text-teal-300",
  list: "bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300",
  any: "bg-gray-100 text-fg-muted dark:bg-zinc-700",
  trigger: "bg-zinc-100 text-fg-muted dark:bg-zinc-800",
};

export function VariableRefPopupBase({
  anchorRect,
  options,
  filter,
  activeIdx,
  allowedDataTypes,
  onSelect,
  onClose,
  onFilteredRef,
}: {
  anchorRect: { top: number; left: number };
  options: VariableRefOption[];
  filter: string;
  activeIdx: number;
  allowedDataTypes?: DataType[];
  onSelect: (option: VariableRefOption) => void;
  onClose: () => void;
  onFilteredRef?: (filtered: VariableRefOption[]) => void;
}) {
  const { t } = useTranslation("tasks");
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    // 按可引用性过滤，而不是类型字面量相等。相等匹配会把 `any` 口（`code.output` /
    // `condition.true`）和标量口从所有带类型限制的输入框里全部漏掉。
    const allowed = allowedDataTypes?.map((dataType) => ({ dataType }));
    const typed = allowed?.length
      ? options.filter((option) => isReferenceable({ dataType: option.dataType }, allowed))
      : options;
    if (!filter) return typed;
    const normalized = filter.toLocaleLowerCase();
    return typed.filter(
      (option) =>
        option.nodeLabel.toLocaleLowerCase().includes(normalized) ||
        option.portLabel.toLocaleLowerCase().includes(normalized) ||
        option.nodeId.toLocaleLowerCase().includes(normalized) ||
        option.portId.toLocaleLowerCase().includes(normalized),
    );
  }, [allowedDataTypes, filter, options]);

  useEffect(() => {
    onFilteredRef?.(filtered);
  }, [filtered, onFilteredRef]);

  useEffect(() => {
    const element = listRef.current?.children[activeIdx] as HTMLElement | undefined;
    element?.scrollIntoView({ block: "nearest" });
  }, [activeIdx]);

  if (options.length === 0) {
    return (
      <DropdownShell
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        pointerAnchor={{ x: anchorRect.left, y: anchorRect.top }}
        offset={0}
        className="z-[80] rounded-lg border border-line bg-surface-elevated p-3 text-caption text-fg-subtle shadow-xl"
      >
        <span data-var-popup>{t("variableRef.noUpstream")}</span>
      </DropdownShell>
    );
  }

  return (
    <DropdownShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pointerAnchor={{ x: anchorRect.left, y: anchorRect.top }}
      offset={0}
      className="z-[80] w-64 overflow-hidden rounded-lg border border-line bg-surface-elevated shadow-xl"
    >
      <div data-var-popup>
        {filter && (
          <div className="px-3 pb-1 pt-2 text-micro text-fg-subtle">
            {t("variableRef.search", { filter })}
          </div>
        )}
        <div ref={listRef} className="max-h-48 overflow-y-auto">
          {filtered.length === 0 ? (
            <div className="px-3 py-2 text-caption text-fg-subtle">{t("variableRef.noMatch")}</div>
          ) : (
            filtered.map((option, index) => (
              <button
                key={`${option.nodeId}-${option.portId}`}
                type="button"
                className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-caption transition-colors ${
                  index === activeIdx ? "bg-blue-50 dark:bg-blue-900/30" : "hover:bg-surface-hover"
                }`}
                onPointerDown={(event) => {
                  event.preventDefault();
                  onSelect(option);
                }}
              >
                <span className="truncate text-fg-secondary">
                  {option.nodeLabel}
                  <span className="mx-0.5 text-fg-subtle">/</span>
                  {option.portLabel}
                </span>
                <span
                  className={`ml-auto shrink-0 rounded px-1.5 py-0.5 text-micro font-medium ${
                    TYPE_COLORS[option.dataType] ?? TYPE_COLORS.any
                  }`}
                >
                  {option.dataType}
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </DropdownShell>
  );
}
