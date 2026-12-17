/**
 * 派任务卡底部的派出方操作（Q272③b，消息中心详情 / 联系人会话共用）：状态标签 + 按状态的
 * 「通过 / 打回 / 取消 / 催一下」。动作都要本机映射（宿主按映射找 request_id 与角色），所以先问宿主
 * （`useLocalTaskMapping`，动作 `lookup`）；没有映射（不是这台机器派出的）或还在查时只显示标签。
 */
import { ColleagueTaskStatusTag } from "./TaskStatusParts";
import { AssignerTaskActions } from "./AssignerTaskActions";
import { assignerActionsFor } from "./assignerRules";
import { ASSIGNER_TEST_ID } from "./assignerConstants";
import { COLLEAGUE_ROLE } from "./constants";
import { LOCAL_MAPPING } from "./taskActionConstants";
import { useLocalTaskMapping } from "./useLocalTaskMapping";

export interface AssignerCardActionsProps {
  shareUuid: string;
  status: string | null | undefined;
  onChanged?: () => void;
}

export function AssignerCardActions({ shareUuid, status, onChanged }: AssignerCardActionsProps) {
  const actionable = !!status && assignerActionsFor(status).length > 0;
  const { mapping } = useLocalTaskMapping(shareUuid, status, actionable);
  if (!status) return null;
  return (
    <div
      data-testid={`${ASSIGNER_TEST_ID.actions}-card`}
      className="flex w-full flex-wrap items-center gap-1"
    >
      <ColleagueTaskStatusTag status={status} role={COLLEAGUE_ROLE.assigner} />
      {actionable && mapping.kind === LOCAL_MAPPING.mapped ? (
        <AssignerTaskActions shareUuid={shareUuid} status={status} onChanged={onChanged} />
      ) : null}
    </div>
  );
}
