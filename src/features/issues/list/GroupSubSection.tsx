/**
 * 组内的子段：一行可收起的小标题（名字、件数、可选的说明）+ 自己的一个列表。「已折叠（外部）」和
 * 「已自动接收」共用。展开状态只在这次打开的页面里记着（不持久化）；正在看的那一条在里面时自动展开。
 * 样式沿用组头开关与 `DataList`，不另做视觉。
 */
import { ChevronDown, ChevronRight } from "../../../shared/ui/icons";
import { useState, type ReactNode } from "react";
import {
  DATA_LIST_SECTION_COUNT_CLASS,
  DATA_LIST_SECTION_HEAD_CLASS,
  DATA_LIST_SECTION_HINT_CLASS,
  DATA_LIST_SECTION_HINT_TEXT_CLASS,
  DATA_LIST_SECTION_ICON_CLASS,
  DATA_LIST_SECTION_TOGGLE_CLASS,
  DataList,
} from "../../../shared/ui/dataList";
import { ISSUE_LIST_CHEVRON_SIZE } from "./constants";

/** 只用到行的 id（已结束页签里还有派出记录行，见 `dispatchRecordRows`）。 */
export interface GroupSubSectionProps<R extends { id: string }> {
  rows: readonly R[];
  activeId: string | null;
  renderRow: (row: R) => ReactNode;
  /** 子段的名字（已翻译）。 */
  label: string;
  /** 件数后面的一句说明（已翻译）；不给就不画。 */
  note?: string;
  /** 一开始是展开还是收起。 */
  defaultOpen: boolean;
  testId: string;
  listTestId: string;
}

/** 没有行时整段不画。 */
export function GroupSubSection<R extends { id: string }>({
  rows,
  activeId,
  renderRow,
  label,
  note,
  defaultOpen,
  testId,
  listTestId,
}: GroupSubSectionProps<R>) {
  const [open, setOpen] = useState(defaultOpen);
  if (rows.length === 0) return null;
  const expanded = open || rows.some((row) => row.id === activeId);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <div data-testid={testId} data-expanded={expanded ? "true" : "false"}>
      <div className={DATA_LIST_SECTION_HEAD_CLASS}>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setOpen(!expanded)}
          className={DATA_LIST_SECTION_TOGGLE_CLASS}
        >
          <Chevron
            size={ISSUE_LIST_CHEVRON_SIZE}
            aria-hidden
            className={DATA_LIST_SECTION_ICON_CLASS}
          />
          <span className="text-fg-muted">{label}</span>
          <span className={DATA_LIST_SECTION_COUNT_CLASS}>{rows.length}</span>
        </button>
        {note && (
          <span className={DATA_LIST_SECTION_HINT_CLASS}>
            <span className={DATA_LIST_SECTION_HINT_TEXT_CLASS}>{note}</span>
          </span>
        )}
      </div>
      {expanded && <DataList data-testid={listTestId}>{rows.map(renderRow)}</DataList>}
    </div>
  );
}
