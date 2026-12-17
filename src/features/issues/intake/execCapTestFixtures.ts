/** 「运行命令」状态测试共用的假数据（useExecCapState、ExecCapRow、execCapRowLogic 的测试在用）。 */
import type { IssueExecCapState } from "../../../generated/commands";
import {
  EXEC_CAP_LOCAL_EDIT,
  EXEC_CAP_NO_EXEC,
  EXEC_CHOICE,
  EXEC_DEFAULT_REASON,
} from "./execCapConstants";

export const EXEC_CAP_TEST_ISSUE = "i-1";

/** 默认是：别人派来的任务，派发人不在白名单，默认不允许，没有手动改过。 */
export function execCapState(patch: Partial<IssueExecCapState> = {}): IssueExecCapState {
  return {
    issueId: EXEC_CAP_TEST_ISSUE,
    external: true,
    cap: EXEC_CAP_NO_EXEC,
    applicable: true,
    effective: EXEC_CHOICE.deny,
    defaultValue: EXEC_CHOICE.deny,
    defaultReason: EXEC_DEFAULT_REASON.notAllowlisted,
    manual: null,
    manualEditable: true,
    ...patch,
  };
}

/** 手动设为允许之后宿主返回的状态。 */
export const EXEC_CAP_ALLOWED: IssueExecCapState = execCapState({
  cap: EXEC_CAP_LOCAL_EDIT,
  effective: EXEC_CHOICE.allow,
  manual: EXEC_CHOICE.allow,
});
