/** 被拒绝退回的任务用到的文案键：待办页的行（并在「待接受」组）、看板卡和详情标题旁的状态。 */
import { ISSUE_LIST_I18N_PREFIX } from "./constants";

const P = `${ISSUE_LIST_I18N_PREFIX}.declinedBack`;

export const DECLINED_BACK_KEY = {
  /** 状态写「待处理」：红色「被拒绝」已经标在来源标签上，不再重复写「已拒绝」；详情标题旁同样。 */
  status: `${P}.status`,
  /** 行上的一句提示：「拒绝原因：」加对方写的原因 `{{reason}}`。 */
  reason: `${P}.reason`,
} as const;
