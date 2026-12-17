/** 待办页「已自动接收」子段（列表）和列底开关（看板）用到的文案键与测试标记。 */
import { ISSUE_LIST_I18N_PREFIX } from "./constants";

const P = `${ISSUE_LIST_I18N_PREFIX}.autoAccepted`;

export const AUTO_ACCEPTED_KEY = {
  /** 子段的名字。 */
  title: `${P}.title`,
  /** 名字后面的说明，带保留天数 `{{days}}`。 */
  note: `${P}.note`,
  /** 行上的绿色标签。 */
  tag: `${P}.tag`,
  /** 行上的一句提示（列表标题旁、看板卡片引文）。 */
  hint: `${P}.hint`,
  /** 看板列底的开关，带件数 `{{count}}`。 */
  boardFold: "issues.board.autoAccepted",
} as const;

export const AUTO_ACCEPTED_TEST_ID = {
  section: "intake-auto-accepted",
  list: "intake-auto-accepted-list",
  boardToggle: "board-auto-accepted-toggle",
} as const;
