/**
 * 「对话定时」页的一组（同待办页 `IssueGroupSection` 的写法）：可收起的组头（箭头、组名、件数、说明）
 * + 组内的行。收起状态只在本页内记（定时组少、刷新不频繁，不另做持久化）。
 */
import { ChevronDown, ChevronRight } from "../../../shared/ui/icons";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  DATA_LIST_SECTION_CLASS,
  DATA_LIST_SECTION_COUNT_CLASS,
  DATA_LIST_SECTION_HEAD_CLASS,
  DATA_LIST_SECTION_HINT_CLASS,
  DATA_LIST_SECTION_HINT_TEXT_CLASS,
  DATA_LIST_SECTION_ICON_CLASS,
  DATA_LIST_SECTION_NAME_CLASS,
  DATA_LIST_SECTION_TOGGLE_CLASS,
  DataList,
} from "../../../shared/ui/dataList";
import { SCHEDULE_I18N_NS } from "./constants";
import { GROUP_CHEVRON_SIZE } from "./listLayout";

export interface ListGroupSectionProps {
  /** 组 id（`data-group`）。 */
  id: string;
  name: string;
  count: number;
  hint?: string;
  defaultCollapsed?: boolean;
  /** 若干行（`DataListRow` / `RunRow`）。 */
  children: ReactNode;
}

export function ListGroupSection({
  id,
  name,
  count,
  hint,
  defaultCollapsed = false,
  children,
}: ListGroupSectionProps) {
  const { t } = useTranslation(SCHEDULE_I18N_NS);
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  const toggle = () => setCollapsed((value) => !value);
  return (
    <section data-group={id} className={DATA_LIST_SECTION_CLASS}>
      <h4 className={DATA_LIST_SECTION_HEAD_CLASS}>
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={t(
            collapsed ? "threadSchedule.group.expand" : "threadSchedule.group.collapse",
            {
              group: name,
            },
          )}
          onClick={toggle}
          className={DATA_LIST_SECTION_TOGGLE_CLASS}
        >
          <Chevron size={GROUP_CHEVRON_SIZE} aria-hidden className={DATA_LIST_SECTION_ICON_CLASS} />
          <span className={DATA_LIST_SECTION_NAME_CLASS}>{name}</span>
          <span className={DATA_LIST_SECTION_COUNT_CLASS}>{count}</span>
        </button>
        {/* 说明那一段点了也收起（同待办页）；键盘走组名那个开关。 */}
        <span onClick={toggle} className={DATA_LIST_SECTION_HINT_CLASS}>
          {hint ? <span className={DATA_LIST_SECTION_HINT_TEXT_CLASS}>{hint}</span> : null}
        </span>
      </h4>
      {collapsed ? null : (
        <DataList data-testid={`thread-schedule-group-${id}`}>{children}</DataList>
      )}
    </section>
  );
}
