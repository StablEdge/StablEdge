/**
 * 统一列表主体（v3 第二节）：表头、按「在等谁」的各组、加载骨架、空态。
 * 只画行，不管数据从哪来；分组结果由页面用 `groupRows` / `shownGroups` 算好传进来。
 * 「已结束」页签只有一组，不画组头，改按日子分段、分批显示（待办历史 F6，`EndedGroupBody`），
 * 派出未成的记录按结束时间穿插在里面（F3b）。
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  DATA_LIST_EMPTY_ACTIONS_CLASS,
  DATA_LIST_EMPTY_CLASS,
  DATA_LIST_EMPTY_TEXT_CLASS,
  DATA_LIST_SECTION_CLASS,
  DATA_LIST_SKELETON_BAR_CLASS,
  DATA_LIST_STACK_CLASS,
  DataList,
  DataListCell,
  DataListHeader,
  DataListRow,
} from "../../../shared/ui/dataList";
import { PagePrimaryButton } from "../../../shared/ui/PageHeader";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { ISSUE_I18N_NS } from "../constants";
import {
  DONE_GROUP,
  EMPTY_STATE_CREATE,
  INTAKE_GROUP,
  ISSUE_LIST_I18N_PREFIX,
  ISSUE_LIST_SKELETON_WIDTHS,
  ISSUE_LIST_WIDTH_CLASS,
  type IssueListView as IssueListViewKey,
} from "./constants";
import { usePendingOffersStore } from "../colleague/pendingOffersStore";
import { DeclinedRowItem } from "./DeclinedRowItem";
import { DispatchRecordRowItem } from "./DispatchRecordRowItem";
import { mergeEndedRows, type DispatchRecordRow, type RecordRow } from "./dispatchRecordRows";
import { EndedGroupBody } from "./EndedGroupBody";
import type { IssueListGroup, IssueListRow } from "./groupRows";
import { IntakeGroupActions, IntakeGroupAside, IntakeGroupBar } from "./IntakeGroupBar";
import { IssueGroupSection } from "./IssueGroupSection";
import { IssueListRowItem, type IssueListRowSlots } from "./IssueListRowItem";
import { ISSUE_TABLE_COLUMNS } from "./tableColumns";

const P = ISSUE_LIST_I18N_PREFIX;

export interface IssueListViewProps extends IssueListRowSlots {
  view: IssueListViewKey;
  /** 要画的组（已去掉空组）。 */
  groups: readonly IssueListGroup[];
  /** 当前视图一行都没有（筛选前）。 */
  empty: boolean;
  /** 首次读取还没回来：画骨架行。 */
  loading: boolean;
  /** 读取失败且手里一条都没有：画一行灰字和「重试」，不当成空态（P-027）。 */
  failed?: boolean;
  onRetry?: () => void;
  activeId: string | null;
  now: number;
  onOpen: (row: IssueListRow) => void;
  onCreate: () => void;
  /** 空态里「看全部任务」：切到能看到全部的视图。 */
  onViewAll: () => void;
  /** 已结束页签里穿插的记录（派出未成 F3b、我拒绝的 F4；筛选后）；其余页签不给。 */
  records?: readonly RecordRow[];
  onOpenRecord?: (row: DispatchRecordRow) => void;
}

const NO_RECORDS: readonly RecordRow[] = [];

/** 我拒绝的点开只读卡（`DeclinedOfferModal`，由页面挂载）。 */
function openDeclined(shareUuid: string): void {
  usePendingOffersStore.getState().selectDeclined(shareUuid);
}

/** 表头：按 `ISSUE_TABLE_COLUMNS` 的顺序与列宽画，和行里的列一一对齐。 */
function ListHeader() {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <DataListHeader aria-hidden data-testid="issue-list-header">
      {ISSUE_TABLE_COLUMNS.map((column) => (
        <DataListCell key={column.key} data-col-head={column.key} {...column.layout}>
          {column.labelKey ? t(column.labelKey) : null}
        </DataListCell>
      ))}
    </DataListHeader>
  );
}

function ListSkeleton() {
  return (
    <DataList aria-busy data-testid="issue-list-skeleton">
      {ISSUE_LIST_SKELETON_WIDTHS.map((width, index) => (
        <DataListRow key={index}>
          <span className={`${DATA_LIST_SKELETON_BAR_CLASS} ${width}`} />
        </DataListRow>
      ))}
    </DataList>
  );
}

function ListFailed({ onRetry }: { onRetry?: () => void }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <div className={DATA_LIST_EMPTY_CLASS} data-testid="issue-list-failed">
      <p className={DATA_LIST_EMPTY_TEXT_CLASS}>{t(`${P}.loadFailed`)}</p>
      {onRetry ? (
        <button type="button" onClick={onRetry} className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}>
          {t(`${P}.retry`)}
        </button>
      ) : null}
    </div>
  );
}

function ListEmpty({
  view,
  onCreate,
  onViewAll,
}: Pick<IssueListViewProps, "view" | "onCreate" | "onViewAll">) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  return (
    <div className={DATA_LIST_EMPTY_CLASS} data-testid="issue-list-empty">
      <p className={DATA_LIST_EMPTY_TEXT_CLASS}>{t(`${P}.empty.${view}`)}</p>
      <div className={DATA_LIST_EMPTY_ACTIONS_CLASS}>
        {EMPTY_STATE_CREATE && (
          <PagePrimaryButton onClick={onCreate}>{t(`${P}.empty.create`)}</PagePrimaryButton>
        )}
        <button type="button" onClick={onViewAll} className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}>
          {t(`${P}.empty.viewAll`)}
        </button>
      </div>
    </div>
  );
}

export function IssueListView({
  view,
  groups,
  empty,
  loading,
  failed = false,
  onRetry,
  activeId,
  now,
  onOpen,
  onCreate,
  onViewAll,
  records = NO_RECORDS,
  onOpenRecord,
  ...slots
}: IssueListViewProps) {
  let body: ReactNode;
  if (loading) body = <ListSkeleton />;
  else if (failed) body = <ListFailed onRetry={onRetry} />;
  else if (view === "done") {
    const issueRows = groups.find((group) => group.key === DONE_GROUP)?.rows ?? [];
    const rows = mergeEndedRows(issueRows, records);
    body = rows.length > 0 && (
      <section
        data-group={DONE_GROUP}
        data-testid={`issue-group-${DONE_GROUP}`}
        className={DATA_LIST_SECTION_CLASS}
      >
        <EndedGroupBody
          rows={rows}
          activeId={activeId}
          now={now}
          renderRow={(row) =>
            row.kind === "declined" ? (
              <DeclinedRowItem
                key={row.id}
                row={row}
                now={now}
                onOpen={(declined) => openDeclined(declined.offer.shareUuid)}
                renderSource={slots.renderSource}
              />
            ) : row.kind === "dispatch" ? (
              <DispatchRecordRowItem
                key={row.id}
                row={row}
                now={now}
                onOpen={(record) => onOpenRecord?.(record)}
                renderSource={slots.renderSource}
              />
            ) : (
              <IssueListRowItem
                key={`${row.kind}:${row.id}`}
                row={row}
                active={row.id === activeId}
                now={now}
                onOpen={onOpen}
                {...slots}
              />
            )
          }
        />
      </section>
    );
  } else
    body = groups.map((group) => {
      const intake = group.key === INTAKE_GROUP;
      return (
        <IssueGroupSection
          key={group.key}
          group={group}
          activeId={activeId}
          now={now}
          onOpen={onOpen}
          banner={intake ? <IntakeGroupBar /> : undefined}
          headAside={intake ? <IntakeGroupAside /> : undefined}
          headActions={intake ? <IntakeGroupActions /> : undefined}
          {...slots}
        />
      );
    });
  return (
    <div
      data-testid="issue-list"
      data-view={view}
      className={`${DATA_LIST_STACK_CLASS} ${ISSUE_LIST_WIDTH_CLASS}`}
    >
      <ListHeader />
      {body}
      {!loading && !failed && empty && (
        <ListEmpty view={view} onCreate={onCreate} onViewAll={onViewAll} />
      )}
    </div>
  );
}
