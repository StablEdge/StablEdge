/**
 * 统一列表「类型」「负责」两列与标题后的一句提示（Q175 D1b 返工）。取值见 `rowColumns`
 *（文件名不叫 `RowColumns.tsx`：Windows 上与 `rowColumns.ts` 只差大小写，会互相遮住）。
 * 列宽、对齐来自表格列定义 `tableColumns`。
 */
import { useTranslation } from "react-i18next";
import {
  DATA_LIST_CELL_HINT_CLASS,
  DATA_LIST_CELL_SECONDARY_CLASS,
} from "../../../shared/ui/dataList";
import { resolveThreadDisplayTitle } from "../../../stores/chatActions/threadTitle";
import { useLiveThreadTitle, usePeerThreadName } from "../../peer-inbox/usePeerThreadName";
import { isExtItem } from "../../../entities/issues/extSource";
import { ISSUE_I18N_NS } from "../constants";
import { ExtRowHint } from "./ExtIntakeTags";
import { TypeValue } from "../IssueTypeValue";
import { ISSUE_LIST_I18N_PREFIX } from "./constants";
import { isAutoAcceptedRow, type IssueListRow } from "./groupRows";
import { issueTypeOf, rowAssigneeOf, rowHintOf } from "./rowColumns";
import { issueColumnClass } from "./tableColumns";

const P = ISSUE_LIST_I18N_PREFIX;

export function TypeCell({ row }: { row: IssueListRow }) {
  return (
    <span className={issueColumnClass("type")} data-col="type">
      <TypeValue type={issueTypeOf(row)} />
    </span>
  );
}

/** 对话还在时按侧栏的标题兜底（空标题显示「新对话」）；已删除 / 保留发件方沿用 `usePeerThreadName`。 */
function ThreadName({ threadId }: { threadId: string }) {
  const { name, reserved } = usePeerThreadName(threadId);
  const live = useLiveThreadTitle(threadId);
  return <>{live !== undefined && !reserved ? resolveThreadDisplayTitle(live) : name}</>;
}

/** 常驻的只读负责人列；行内改负责人走浮层里的 chip。 */
export function AssigneeCell({ row }: { row: IssueListRow }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const who = rowAssigneeOf(row);
  let label;
  switch (who.kind) {
    case "self":
      label = t(`${P}.assignee.self`);
      break;
    case "colleague":
      label = who.name;
      break;
    case "thread":
      label = <ThreadName threadId={who.threadId} />;
      break;
    case "newThread":
      label = t(`${P}.assignee.newThread`);
      break;
    case "none":
      label = t(`${P}.assignee.none`);
      break;
    case "label":
      label = t(who.key);
      break;
  }
  return (
    <span
      className={issueColumnClass("assignee", DATA_LIST_CELL_SECONDARY_CLASS)}
      data-col="assignee"
    >
      {label}
    </span>
  );
}

export function RowHintText({ row }: { row: IssueListRow }) {
  const { t } = useTranslation(ISSUE_I18N_NS);
  if (row.kind === "intake" && isExtItem(row.item) && !isAutoAcceptedRow(row)) {
    return <ExtRowHint item={row.item} />;
  }
  const hint = rowHintOf(row);
  if (!hint) return null;
  const text = "text" in hint ? hint.text : t(hint.key, { ...hint.values });
  return (
    <span className={DATA_LIST_CELL_HINT_CLASS} data-col="hint" title={text}>
      {text}
    </span>
  );
}
