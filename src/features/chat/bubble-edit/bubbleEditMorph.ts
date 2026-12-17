/**
 * 气泡进出编辑的变形补间（WAAPI）：外框高度、内边距、圆角、底色一起补间，模式条从 0 长出，
 * 操作条稍晚淡入；退出反向。用 element.animate 而不是 CSS transition：中途反向时能从当前帧的
 * 计算值接着走，不会跳回上一个终态。
 *
 * 钉住外框（方案 D）：补间期间经滚动层的 holdElementPosition 每帧把外框顶的位移补回滚动容器，
 * 模式条往上长、外框不被推下去。吸顶、进入时离可视区顶部太近时不钉（退回方案 B），见 anchorFor。
 */
import { prefersReducedMotion } from "../../../shared/ui/motion/prefersReducedMotion";
import { holdElementPosition, type PositionHold } from "../render-window/elementPositionHold";
import { CHAT_SCROLL_ROOT_ATTR } from "../system-turn/constants";
import {
  BUBBLE_EDIT_ANCHOR_MIN_TOP_PX,
  BUBBLE_EDIT_BAR_DELAY_RATIO,
  BUBBLE_EDIT_BAR_IN_EASING,
  BUBBLE_EDIT_BAR_IN_RATIO,
  BUBBLE_EDIT_BAR_OUT_EASING,
  BUBBLE_EDIT_BAR_OUT_RATIO,
  BUBBLE_EDIT_BAR_SHIFT,
  BUBBLE_EDIT_MORPH_EASING,
  BUBBLE_EDIT_MORPH_MS,
  PINNED_LEAD_SELECTOR,
} from "./constants";

/** 参与补间的外框属性（高度另量 border-box 像素值）。 */
const FRAME_PROPS = [
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "borderBottomRightRadius",
  "borderBottomLeftRadius",
  "backgroundColor",
] as const;

const HIDDEN_BAR: Keyframe = { height: "0px", opacity: "0" };
const PX = "px";
const OVERFLOW_HIDDEN = "hidden";

export interface MorphParts {
  frame: HTMLElement;
  /** 模式条的外层（补间它的高度，内部的 mb-2 被它收进来）。 */
  header: HTMLElement | null;
  /** 操作条的外层。 */
  bar: HTMLElement | null;
  /** 编辑区 + 操作条那一列：补间期间锁宽，长文字不边动边重新折行。 */
  column: HTMLElement | null;
}

/** 能钉外框时记下的滚动容器和外框顶位置（外框变化之前量）。 */
export interface AnchorSpot {
  container: HTMLElement;
  top: number;
}

export interface MorphRun {
  animations: Animation[];
  /** 外框那条补间结束（或被取消）时兑现。 */
  finished: Promise<void>;
  /** 去掉补间期间加的内联样式、停掉补偿、交还滚动。 */
  release: () => void;
}

/** jsdom 没有 Element.animate；减少动态效果时也直接切换。 */
export function canMorph(): boolean {
  return (
    typeof Element !== "undefined" &&
    typeof Element.prototype.animate === "function" &&
    !prefersReducedMotion()
  );
}

export function snapFrame(frame: HTMLElement): Keyframe {
  const style = getComputedStyle(frame);
  const snap: Keyframe = { height: `${frame.getBoundingClientRect().height}${PX}` };
  for (const prop of FRAME_PROPS) snap[prop] = style[prop];
  return snap;
}

function snapBar(el: HTMLElement): Keyframe {
  return {
    height: `${el.getBoundingClientRect().height}${PX}`,
    opacity: getComputedStyle(el).opacity,
  };
}

/**
 * 该不该钉外框：吸顶时外框本来就不动；`needsRoomAbove`（进入）时模式条要往上长，
 * 离可视区顶部不够一条模式条就不钉。只量不持有，真正开始补间时再 holdAt。
 */
export function anchorFor(frame: HTMLElement, needsRoomAbove: boolean): AnchorSpot | null {
  const container = frame.closest<HTMLElement>(`[${CHAT_SCROLL_ROOT_ATTR}]`);
  if (!container || frame.closest(PINNED_LEAD_SELECTOR)) return null;
  const top = frame.getBoundingClientRect().top;
  const roomAbove = top - container.getBoundingClientRect().top;
  if (needsRoomAbove && roomAbove < BUBBLE_EDIT_ANCHOR_MIN_TOP_PX) return null;
  return { container, top };
}

export function holdAt(spot: AnchorSpot | null, frame: HTMLElement): PositionHold | null {
  return spot ? holdElementPosition(spot.container, frame, spot.top) : null;
}

/** 不补间时（减少动态效果 / 没有 WAAPI）也把外框补回原位一次。 */
export function keepOnce(spot: AnchorSpot | null, frame: HTMLElement): void {
  const hold = holdAt(spot, frame);
  hold?.keep();
  hold?.release();
}

function lockStyles(parts: MorphParts): () => void {
  const { frame, header, column } = parts;
  frame.style.overflow = OVERFLOW_HIDDEN;
  if (header) header.style.overflow = OVERFLOW_HIDDEN;
  if (column) column.style.width = `${column.getBoundingClientRect().width}${PX}`;
  return () => {
    frame.style.overflow = "";
    if (header) header.style.overflow = "";
    if (column) column.style.width = "";
  };
}

function runWith(parts: MorphParts, hold: PositionHold | null, animations: Animation[]): MorphRun {
  const unlock = lockStyles(parts);
  let frameId = 0;
  let done = false;
  const finished = animations[0].finished.then(
    () => undefined,
    () => undefined,
  );
  if (hold) {
    // 提交后、绘制前先补一次：首帧就不让外框往下跳。
    hold.keep();
    const loop = () => {
      if (done) return;
      hold.keep();
      frameId = requestAnimationFrame(loop);
    };
    frameId = requestAnimationFrame(loop);
  }
  return {
    animations,
    finished,
    release: () => {
      if (done) return;
      done = true;
      cancelAnimationFrame(frameId);
      unlock();
      hold?.keep();
      hold?.release();
    },
  };
}

/** 进入：DOM 已是编辑态，从常态快照补间到编辑态的自然值。 */
export function startEnter(parts: MorphParts, from: Keyframe, spot: AnchorSpot | null): MorphRun {
  const { frame, header, bar } = parts;
  const to = snapFrame(frame);
  const headerTo = header ? snapBar(header) : null;
  const timing = { duration: BUBBLE_EDIT_MORPH_MS, easing: BUBBLE_EDIT_MORPH_EASING };
  const animations = [frame.animate([from, to], timing)];
  if (header && headerTo) animations.push(header.animate([HIDDEN_BAR, headerTo], timing));
  if (bar) {
    animations.push(
      bar.animate(
        [
          { opacity: 0, transform: BUBBLE_EDIT_BAR_SHIFT },
          { opacity: 1, transform: "none" },
        ],
        {
          duration: BUBBLE_EDIT_MORPH_MS * BUBBLE_EDIT_BAR_IN_RATIO,
          delay: BUBBLE_EDIT_MORPH_MS * BUBBLE_EDIT_BAR_DELAY_RATIO,
          easing: BUBBLE_EDIT_BAR_IN_EASING,
          fill: "backwards",
        },
      ),
    );
  }
  return runWith(parts, holdAt(spot, frame), animations);
}

/** 退出的起点：当前帧的计算值（可能正在进入补间的中途）。 */
export interface ExitStart {
  frame: Keyframe;
  header: Keyframe | null;
  barOpacity: string | null;
}

export function snapExitStart(parts: MorphParts): ExitStart {
  return {
    frame: snapFrame(parts.frame),
    header: parts.header ? snapBar(parts.header) : null,
    barOpacity: parts.bar ? getComputedStyle(parts.bar).opacity : null,
  };
}

/** 退出：DOM 仍是编辑态，补间到常态快照后保持（fill forwards），由调用方换回常态 DOM。 */
export function startExit(
  parts: MorphParts,
  start: ExitStart,
  to: Keyframe,
  spot: AnchorSpot | null,
): MorphRun {
  const { frame, header, bar } = parts;
  const timing: KeyframeAnimationOptions = {
    duration: BUBBLE_EDIT_MORPH_MS,
    easing: BUBBLE_EDIT_MORPH_EASING,
    fill: "forwards",
  };
  const animations = [frame.animate([start.frame, to], timing)];
  if (header && start.header) animations.push(header.animate([start.header, HIDDEN_BAR], timing));
  if (bar && start.barOpacity !== null) {
    animations.push(
      bar.animate([{ opacity: start.barOpacity }, { opacity: 0 }], {
        duration: BUBBLE_EDIT_MORPH_MS * BUBBLE_EDIT_BAR_OUT_RATIO,
        easing: BUBBLE_EDIT_BAR_OUT_EASING,
        fill: "forwards",
      }),
    );
  }
  return runWith(parts, holdAt(spot, frame), animations);
}
