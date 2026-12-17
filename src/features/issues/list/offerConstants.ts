/** 同事派来、待接受的任务（Q-135）在待办页里用到的文案键与测试标记。 */
import { ISSUE_LIST_I18N_PREFIX } from "./constants";

const P = `${ISSUE_LIST_I18N_PREFIX}.offer`;

/** 行上的一句提示（列表标题旁、看板卡片引文）。 */
export const OFFER_ROW_HINT_KEY = `${P}.hint`;

export const OFFER_MODAL_KEY = {
  title: `${P}.title`,
  hint: OFFER_ROW_HINT_KEY,
  unavailable: `${P}.unavailable`,
  loading: "issues.detail.loading",
  loadFailed: "issues.quick.loadFailed",
  retry: "issues.quick.retry",
} as const;

export const OFFER_MODAL_TEST_ID = {
  card: "issue-offer-card",
  error: "issue-offer-error",
  gone: "issue-offer-gone",
} as const;
