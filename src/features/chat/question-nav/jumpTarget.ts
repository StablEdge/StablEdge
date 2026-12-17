/**
 * 问题导航跳转的落点几何：找轮次容器、按文档流原始位置算问题气泡顶边、把它滚到视口顶部。
 * 从 useQuestionNav 拆出，供直接跳转（已挂载）与待定位落定（补页 / 移窗后挂载）共用。
 */

/**
 * 定位滚动发出后最多等这么久 `scrollend`，再交还对自动贴底的持有。目标就在当前位置（不滚动）或
 * WebView 不派发 scrollend 时靠它兜底。
 */
export const NAV_HOLD_RELEASE_FALLBACK_MS = 1200;

/**
 * 导航跳转一律即时定位，不做平滑动画。平滑滚动的目标是发出时的绝对 scrollTop：途中越过历史哨兵
 * 会在上方插入轮次，PrependScrollAnchor / 原生锚定刚补上的位移会被动画的下一帧拉回旧坐标，
 * 最终落在上方新插入的内容里（11-21 dev 实测落到「请继续」）。验收（B06 / B07）只要求落点和
 * 高亮准确，不要求动画。
 */
export const NAV_JUMP_SCROLL_BEHAVIOR: ScrollBehavior = "auto";

/**
 * 模型切换分割线的 DOM 标记。切换行跳转落定后闪现分割线本身：分割线只是一行小字，落在视口顶部
 * 不显眼，下方问题气泡又不是用户点的那一行，旧版只闪气泡，看起来像「没跳」。
 */
export const MODEL_SWITCH_DIVIDER_ATTR = "data-model-switch-divider";

/**
 * 用户气泡的圆角面板（外层还包着复制 / 分享行）。所有跳转落到用户消息时只给它闪底色，
 * 见 features/jump-highlight（--jump-highlight-bg）。
 */
export const USER_BUBBLE_SURFACE_ATTR = "data-user-bubble-surface";

/** `question` 定位到用户气泡；`modelSwitch` 定位到轮次顶部，那里是模型切换分割线。 */
export type QuestionNavTarget = "question" | "modelSwitch";

/**
 * 轮次外层容器（id 即领起它的用户 turn id）。只测量这一层：离屏轮次带
 * `content-visibility: auto`，对其内部节点调 getBoundingClientRect 会强制把整轮排版出来。
 */
export function findRound(content: HTMLElement, turnId: string): HTMLElement | null {
  for (const row of content.querySelectorAll<HTMLElement>("[data-round-id]")) {
    if (row.dataset.roundId === turnId) return row;
  }
  return null;
}

export function userBubbleIn(round: HTMLElement): HTMLElement {
  return round.querySelector<HTMLElement>("[data-anchor-role='user']") ?? round;
}

/**
 * 目标在文档流中的原始顶边（视口坐标）。问题气泡外层是 sticky 容器：所在轮次已滚过时它被
 * 推到轮次底部，直接测它（或对它 scrollIntoView）会落到轮次底部，所以改用前一个兄弟的底边
 * 加上自身外边距推算；落点与吸顶位置一致，跳转后不会再跳一下。
 */
function naturalTopOf(round: HTMLElement, target: QuestionNavTarget): number {
  if (target === "modelSwitch") return round.getBoundingClientRect().top;
  const wrapper = userBubbleIn(round).parentElement;
  if (!wrapper || wrapper === round || !round.contains(wrapper)) {
    return round.getBoundingClientRect().top;
  }
  const previous = wrapper.previousElementSibling;
  if (!previous) return round.getBoundingClientRect().top;
  return (
    previous.getBoundingClientRect().bottom + (parseFloat(getComputedStyle(wrapper).marginTop) || 0)
  );
}

/** 把目标放到视口顶部所需的 scrollTop（内容坐标，不随当前滚动位置变）。 */
export function targetScrollTop(
  scrollBox: HTMLElement,
  round: HTMLElement,
  target: QuestionNavTarget,
): number {
  return scrollBox.scrollTop + naturalTopOf(round, target) - scrollBox.getBoundingClientRect().top;
}

export function scrollToTarget(
  scrollBox: HTMLElement | null,
  round: HTMLElement,
  target: QuestionNavTarget,
  behavior: ScrollBehavior,
) {
  if (!scrollBox) {
    round.scrollIntoView({ behavior, block: "start" });
    return;
  }
  scrollBox.scrollTo({ top: targetScrollTop(scrollBox, round, target), behavior });
}

/**
 * 定位滚动结束（scrollend）后调用 `release`；收不到时按兜底时长调用。返回的函数提前结束等待
 * 并立即交还（新的跳转接手、卸载）。
 */
export function releaseAfterScroll(scrollBox: HTMLElement | null, release: () => void) {
  if (!scrollBox) {
    release();
    return release;
  }
  let timer = 0;
  const finish = () => {
    window.clearTimeout(timer);
    scrollBox.removeEventListener("scrollend", finish);
    release();
  };
  timer = window.setTimeout(finish, NAV_HOLD_RELEASE_FALLBACK_MS);
  scrollBox.addEventListener("scrollend", finish);
  return finish;
}
