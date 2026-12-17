/**
 * 问题导航虚拟列表与来信合组的常量。行高与 index.css 里 `.sd-questionNav` 的行高变量一致
 * （navRowLayout.test 校验）：虚拟列表靠它们算每行位置，CSS 用 `height` 把行钉死在这个高度。
 */

/** 各行型的固定高度（px）。 */
export const NAV_ROW_HEIGHT = {
  /** 普通问题行（`--question-nav-item-height`）。 */
  QUESTION: 22,
  /** 来信 / 子代理结论行（`--question-nav-source-height`）。 */
  SOURCE: 20,
  /** 模型切换分隔行（`--question-nav-switch-height`）。 */
  SWITCH: 16,
  /** 连续来源行合成的组行，与来源行同高。 */
  GROUP: 20,
} as const;

/** 可视区上下各多渲染的行数：快速滚动时下一屏已在 DOM 里。 */
export const NAV_VIRTUAL_OVERSCAN_ROWS = 8;

/** 连续来源行达到这个条数才合成一组。 */
export const NAV_SOURCE_GROUP_MIN = 2;

/** 组的来源种类：全是来信 / 全是子代理结论 / 全是定时 / 混合（含其它系统轮）。 */
export const NAV_GROUP_TONE = {
  PEER: "peer",
  SUBAGENT: "subagent",
  SCHEDULE: "schedule",
  MIXED: "mixed",
} as const;

export type NavGroupTone = (typeof NAV_GROUP_TONE)[keyof typeof NAV_GROUP_TONE];

/** 组行文案的 i18n key（chat 命名空间），按来源种类取。 */
export const NAV_GROUP_LABEL_KEY: Record<NavGroupTone, string> = {
  [NAV_GROUP_TONE.PEER]: "questionNav.groupPeer",
  [NAV_GROUP_TONE.SUBAGENT]: "questionNav.groupSubagent",
  [NAV_GROUP_TONE.SCHEDULE]: "questionNav.groupSchedule",
  [NAV_GROUP_TONE.MIXED]: "questionNav.groupMixed",
};

/** 组行悬停提示：收起时提示可展开，展开时提示可收起。 */
export const NAV_GROUP_TIP_KEY = {
  EXPAND: "questionNav.groupExpandTip",
  COLLAPSE: "questionNav.groupCollapseTip",
} as const;

/** 组行的测试 / 定位标识（与单行的 `question-nav-item` 区分）。 */
export const NAV_GROUP_TEST_ID = "question-nav-group";

/** 窗口外占位块的测试标识。 */
export const NAV_SPACER_TEST_ID = "question-nav-spacer";
