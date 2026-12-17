/**
 * 接收方对派任务做一步（接受 / 拒绝 / 交回，Q175-D9）失败时的提示文案：按错误码选 i18n key，不看 message。
 *
 * 不复用 `dispatchErrorKey`：那是「派出失败」专用（「没能派给同事…」），套到接受 / 拒绝 / 交回上说法不对。
 * 顺序：宿主派任务码 `SHARE_TASK_*`（`issues.colleague.error.*`）→ 任务域 `ISSUE_*`（`issues.error.*`）
 * → shares 通用码（复用 `colleagueShare:errors.*`）→ 兜底「操作没有完成」带原因。
 */
import { CommandError } from "../../../platform/invoke";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import { issueErrorDetail, issueErrorKey } from "../issueLogic";
import { COLLEAGUE_ERROR_I18N_PREFIX } from "./constants";
import { SHARE_TASK_CODE_NAME } from "./taskCodes";

/**
 * 派任务场景里另有说法的 shares 通用码（Q272③b）：不存在 / 已撤回 / 内容不合法 / 太长 / 太频繁。
 * 已撤回在任务里说「对方已撤回这条任务」（Q272⑥），不用转发的说法。
 * 码名从同事分享登记点取，用到时才读（登记点与待办模块成环，模块顶层读会读到未初始化的绑定）。
 */
function taskCodeNames(): readonly string[] {
  const name = TEAM_SHARE.codeName;
  return [
    ...Object.values(SHARE_TASK_CODE_NAME),
    name.NOT_FOUND,
    name.REVOKED,
    name.CONTENT_INVALID,
    name.TOO_LARGE,
    name.RATE_LIMITED,
  ];
}
const NS_SEPARATOR = ":";

export interface TaskActionErrorText {
  /** 完整 i18n key（跨命名空间时带 `ns:` 前缀）。 */
  key: string;
  /** 兜底文案里的 `{{detail}}`。 */
  detail: string;
}

export function taskActionErrorText(error: unknown): TaskActionErrorText {
  const detail = issueErrorDetail(error);
  const code = CommandError.is(error) ? error.code : null;
  if (code && taskCodeNames().includes(code)) {
    return { key: `${COLLEAGUE_ERROR_I18N_PREFIX}.${code}`, detail };
  }
  const issueKey = issueErrorKey(error);
  if (issueKey !== issueErrorKey(null)) return { key: issueKey, detail };
  const kind = code ? TEAM_SHARE.errorKindOf(code) : TEAM_SHARE.errorKindGeneric;
  if (kind !== TEAM_SHARE.errorKindGeneric) {
    return { key: `${TEAM_SHARE.i18nNs}${NS_SEPARATOR}${TEAM_SHARE.errorI18nKey(kind)}`, detail };
  }
  return { key: issueKey, detail };
}
