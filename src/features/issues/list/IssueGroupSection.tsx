/**
 * 统一列表的一组：可收起的组头（图标、组名、件数、说明）+ 组内的行。收起状态在
 * `collapsedGroupsStore` 里按账号持久化。待接入组头另挂组名旁的说明、右侧的操作与组头下的出错提示。
 *
 * 组头是固定行高的一行：收起开关是组名那一段，说明文字那一段点了也收起（不可聚焦），
 * 附件与操作是独立的按钮，不嵌在开关里。
 *
 * Q332：折叠的外部待接入单收进组内的「已折叠（外部）」子段（`QuietFoldSection`）。
 * 命中待接入规则、已经建成任务的单列在「已自动接收」子段（`AutoAcceptedSection`），排在折叠段前面。
 */
import { ChevronDown, ChevronRight } from "../../../shared/ui/icons";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  DATA_LIST_SECTION_ACTIONS_CLASS,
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
import { ISSUE_I18N_NS } from "../constants";
import { AutoAcceptedSection } from "./AutoAcceptedSection";
import { useIssueListCollapsedStore } from "./collapsedGroupsStore";
import { ExtVoidedSections, useWithoutExtRejected } from "./ExtVoidedSections";
import {
  GROUPS_WITH_HINT,
  INTAKE_GROUP,
  ISSUE_LIST_CHEVRON_SIZE,
  ISSUE_LIST_I18N_PREFIX,
} from "./constants";
import { splitQuietRows, type IssueListGroup, type IssueListRow } from "./groupRows";
import { IssueListRowItem, type IssueListRowSlots } from "./IssueListRowItem";
import { GroupGlyph } from "./ListGlyphs";
import { QuietFoldSection } from "./QuietFoldSection";

const P = ISSUE_LIST_I18N_PREFIX;

export interface IssueGroupSectionProps extends IssueListRowSlots {
  group: IssueListGroup;
  activeId: string | null;
  now: number;
  onOpen: (row: IssueListRow) => void;
  /** 组头下方、行上方的附加内容（待接入组的出错提示）。 */
  banner?: ReactNode;
  /** 紧跟组名与件数的附件（待接入的 ⓘ 与模式标签）。 */
  headAside?: ReactNode;
  /** 组头右侧的操作（待接入的「显示全部」与刷新）；收起时也留着。 */
  headActions?: ReactNode;
}

export function IssueGroupSection({
  group,
  activeId,
  now,
  onOpen,
  banner,
  headAside,
  headActions,
  ...slots
}: IssueGroupSectionProps) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const collapsed = useIssueListCollapsedStore((state) => state.collapsed.includes(group.key));
  const toggle = useIssueListCollapsedStore((state) => state.toggle);
  const name = t(`${P}.group.${group.key}`);
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  const onToggle = () => toggle(group.key);
  const { shown: allShown, autoAccepted, quiet } = splitQuietRows(group.rows);
  const shown = useWithoutExtRejected(allShown);
  // 只有子段、没有照常显示的行时，不画空的列表外壳。
  const onlySubSections = shown.length === 0 && (autoAccepted.length > 0 || quiet.length > 0);
  const renderRow = (row: IssueListRow) => (
    <IssueListRowItem
      key={`${row.kind}:${row.id}`}
      row={row}
      active={row.id === activeId}
      now={now}
      onOpen={onOpen}
      {...slots}
    />
  );
  return (
    <section data-group={group.key} className={DATA_LIST_SECTION_CLASS}>
      <h4 className={DATA_LIST_SECTION_HEAD_CLASS}>
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={t(collapsed ? `${P}.expand` : `${P}.collapse`, { group: name })}
          onClick={onToggle}
          className={DATA_LIST_SECTION_TOGGLE_CLASS}
        >
          <Chevron
            size={ISSUE_LIST_CHEVRON_SIZE}
            aria-hidden
            className={DATA_LIST_SECTION_ICON_CLASS}
          />
          <GroupGlyph group={group.key} />
          <span className={DATA_LIST_SECTION_NAME_CLASS}>{name}</span>
          <span className={DATA_LIST_SECTION_COUNT_CLASS}>{group.count}</span>
        </button>
        {headAside}
        {/* 说明那一段点了也收起（同原来整行可点）；键盘走组名那个开关。 */}
        <span onClick={onToggle} className={DATA_LIST_SECTION_HINT_CLASS}>
          {GROUPS_WITH_HINT.includes(group.key) && (
            <span className={DATA_LIST_SECTION_HINT_TEXT_CLASS}>
              {t(`${P}.groupHint.${group.key}`)}
            </span>
          )}
        </span>
        {headActions && <span className={DATA_LIST_SECTION_ACTIONS_CLASS}>{headActions}</span>}
      </h4>
      {!collapsed && (
        <>
          {banner}
          {!onlySubSections && (
            <DataList
              data-testid={group.key === INTAKE_GROUP ? "intake-list" : `issue-group-${group.key}`}
            >
              {shown.map(renderRow)}
            </DataList>
          )}
          <AutoAcceptedSection rows={autoAccepted} activeId={activeId} renderRow={renderRow} />
          <QuietFoldSection rows={quiet} activeId={activeId} renderRow={renderRow} />
          {group.key === INTAKE_GROUP && (
            <ExtVoidedSections activeId={activeId} renderRow={renderRow} />
          )}
        </>
      )}
    </section>
  );
}
