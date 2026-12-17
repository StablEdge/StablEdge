/**
 * 拖线松手在空白处时的节点选择层（内测反馈 0100）。锚在松手点右侧，越界由弹层底座翻转；
 * 打开即聚焦搜索框，↑↓ 跳过置灰项，Enter 选中，Esc / 点外面关闭。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { XYPosition } from "@xyflow/react";

import { CONTEXT_MENU_PANEL_CLASS } from "../../../../shared/ui/overlay/ContextMenuShell";
import { DropdownShell } from "../../../../shared/ui/overlay/DropdownShell";
import { TASK_NODE_LABEL_KEYS } from "../../constants";
import { NodePickerRow } from "./NodePickerRow";
import type { NodePickerDirection, NodePickerGroup } from "./nodePickerCandidates";
import { NODE_PICKER } from "./nodePickerConstants";
import {
  filterNodePickerGroups,
  firstEnabledType,
  flattenNodePickerGroups,
  stepEnabledType,
} from "./nodePickerModel";

interface NodePickerPopoverProps {
  anchor: XYPosition;
  direction: NodePickerDirection;
  groups: NodePickerGroup[];
  onSelect: (nodeType: string) => void;
  onClose: () => void;
}

export function NodePickerPopover({
  anchor,
  direction,
  groups,
  onSelect,
  onClose,
}: NodePickerPopoverProps) {
  const { t } = useTranslation("tasks");
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");

  const labelOf = useCallback(
    (nodeType: string) =>
      TASK_NODE_LABEL_KEYS[nodeType] ? t(TASK_NODE_LABEL_KEYS[nodeType]) : nodeType,
    [t],
  );
  const visibleGroups = useMemo(
    () => filterNodePickerGroups(groups, query, labelOf),
    [groups, labelOf, query],
  );
  const items = useMemo(() => flattenNodePickerGroups(visibleGroups), [visibleGroups]);
  const [activeType, setActiveType] = useState<string | null>(() => firstEnabledType(items));

  // 弹层底座不自动聚焦；挂上即聚焦搜索框，松手后直接打字。
  const focusOnMount = useCallback((input: HTMLInputElement | null) => input?.focus(), []);

  useEffect(() => {
    if (!activeType) return;
    const row = listRef.current?.querySelector(`[data-picker-type="${activeType}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [activeType]);

  const changeQuery = (next: string) => {
    setQuery(next);
    const nextItems = flattenNodePickerGroups(filterNodePickerGroups(groups, next, labelOf));
    setActiveType(firstEnabledType(nextItems));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActiveType(stepEnabledType(items, activeType, event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (activeType) onSelect(activeType);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  return (
    <DropdownShell
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      pointerAnchor={anchor}
      placement="right-start"
      offset={0}
      role="dialog"
      className={`${CONTEXT_MENU_PANEL_CLASS} ${NODE_PICKER.panelWidthClass}`}
    >
      <input
        ref={focusOnMount}
        value={query}
        onChange={(event) => changeQuery(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={t("graph.nodePicker.search")}
        aria-label={t("graph.nodePicker.search")}
        className="mb-1 w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-caption text-fg
                   outline-none placeholder:text-fg-subtle focus:border-line-strong"
      />
      <div ref={listRef} className={`${NODE_PICKER.listMaxHeightClass} overflow-y-auto`}>
        {visibleGroups.length === 0 ? (
          <p className="px-2.5 py-2 text-caption text-fg-subtle">{t("graph.nodePicker.noMatch")}</p>
        ) : (
          visibleGroups.map((group) => (
            <div key={group.labelKey} role="group" aria-label={t(group.labelKey)}>
              <p className="px-2.5 pb-1 pt-1.5 text-micro uppercase tracking-wide text-fg-subtle">
                {t(group.labelKey)}
              </p>
              {group.candidates.map((candidate) => (
                <NodePickerRow
                  key={candidate.type}
                  candidate={candidate}
                  direction={direction}
                  label={labelOf(candidate.type)}
                  active={candidate.type === activeType}
                  onHover={setActiveType}
                  onSelect={onSelect}
                />
              ))}
            </div>
          ))
        )}
      </div>
    </DropdownShell>
  );
}
