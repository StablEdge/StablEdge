/**
 * 输入框上方「待确认」胶囊（悬浮作答，12-09）：文案键全部复用已有的 13 语种键，不新加。
 */
import { NAV_I18N } from "../master-slave/question/mirrorConstants";

export const DECISION_DOCK_I18N = {
  /** 「N 件待确认」，与原来那条独立提醒条的状态标签同一句。 */
  COUNT: "masterSlave.question.strip.tag",
  /** 泡泡表头标题，与卡片上的「待确认」状态同一档。 */
  TITLE: "decision.status.waiting",
  POSITION: NAV_I18N.POSITION,
  PREV: NAV_I18N.PREV,
  NEXT: NAV_I18N.NEXT,
  /** 在对话中查看：走原来的定位高亮。 */
  LOCATE: "masterSlave.question.mirror.action.locate",
  CLOSE: "bubble.collapse",
  /** 密钥类提问失效后只能移除。 */
  REMOVE: "focus.bar.removeTarget",
} as const;

export const DECISION_DOCK_TEST_ID = {
  CHIP: "decision-dock",
  PREV: "decision-dock-prev",
  NEXT: "decision-dock-next",
  LOCATE: "decision-dock-locate",
  CLOSE: "decision-dock-close",
  REMOVE: "decision-dock-remove",
  ELSEWHERE: "decision-dock-elsewhere",
} as const;

/** 「在对话中查看」后面的小箭头。 */
export const DECISION_DOCK_SMALL_ICON_SIZE = 12;
