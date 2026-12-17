/**
 * 列表行内的负责人插槽：插槽沿用 `onChange` 口径，这里接到负责人面板的「确定」上。
 * 面板本来就只管负责人，插槽里的 `withReviewer`（行内不出验收人）不用再看。
 */
import type { RowAssigneeSlotProps } from "../list/IssueRowActions";
import { AssigneePanel } from "./AssigneePanel";

export function RowAssigneePanel({
  value,
  onChange,
  groups,
  excludeThreadIds,
  excludeColleagueUuids,
  disabled,
  onRecall,
  colleagueLeft,
  chipNote,
}: RowAssigneeSlotProps) {
  return (
    <AssigneePanel
      value={value}
      onConfirm={onChange}
      groups={groups}
      excludeThreadIds={excludeThreadIds}
      excludeColleagueUuids={excludeColleagueUuids}
      disabled={disabled}
      onRecall={onRecall}
      colleagueLeft={colleagueLeft}
      chipNote={chipNote}
    />
  );
}
