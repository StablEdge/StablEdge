/**
 * chip 拖拽时的两层视觉反馈，都挂在 body 上、不进编辑区 DOM：
 *
 * - 跟手 chip（ghost）：拖起的 chip 的副本，零延迟贴着指针；松手时从指针处滑进落点，
 *   取消时滑回原位，再换成真实 chip——不会从页面角落飞过来，也不会凭空闪现。
 * - 放大镜窗孔（loupe）：编辑区的只读副本按倍率放大，插入光标居中，吸附在插入点所在行
 *   上方，像 iOS 拖动文本时的放大镜。
 */
import { prefersReducedMotion } from "../../../shared/ui/motion/prefersReducedMotion";
import {
  DRAG_GHOST_SCALE,
  DRAG_SETTLE_FALLBACK_MS,
  DRAG_SETTLE_MS,
  LOUPE_HEIGHT_PX,
  LOUPE_LINE_GAP_PX,
  LOUPE_VIEWPORT_EDGE_PX,
  LOUPE_WIDTH_PX,
  LOUPE_ZOOM,
  TEXT_LOUPE_SIDE_CHARS,
} from "./constants";
import { createDropCaret } from "./dropCaret";

const GHOST_CLASS = "pointer-events-none fixed left-0 top-0 z-50 shadow-lg cursor-grabbing";
const LOUPE_CLASS =
  "pointer-events-none fixed z-50 overflow-hidden rounded-full border border-line bg-user-message shadow-lg origin-bottom transition-[opacity,transform] duration-150 ease-out";
const LOUPE_HIDDEN_CLASS = "opacity-0 scale-75";
const LOUPE_SHOWN_CLASS = "opacity-100 scale-100";
/** 文字放大气泡：竖线始终居中，左侧字靠右、右侧字靠左，超出部分裁掉。 */
const TEXT_LOUPE_ROW_CLASS =
  "grid grid-cols-[1fr_auto_1fr] items-center whitespace-pre text-fg leading-none";
/** 用 flex 而不是 text-align 对齐：放不下时 justify-end 往左溢出，裁掉的是远离竖线的字。 */
const TEXT_LOUPE_BEFORE_CLASS = "flex justify-end overflow-hidden";
const TEXT_LOUPE_AFTER_CLASS = "flex justify-start overflow-hidden";
const NEWLINE = "\n";
/** 落位期间把真实 chip 藏起来，避免与滑动中的副本同时出现两个。 */
const LANDING_CLASS = "opacity-0";
export const DRAG_GHOST_ATTR = "data-chip-drag-ghost";
export const DRAG_LOUPE_ATTR = "data-chip-drag-loupe";

export interface DragGhost {
  move: (x: number, y: number) => void;
  /** 滑到 `target` 当前位置后移除自身；`target` 在滑动期间隐藏。 */
  settle: (target: HTMLElement) => void;
  remove: () => void;
}

/**
 * `grab` 是指针相对副本左上角的抓取偏移；不给时按 `chip` 在页面上的位置算
 *（选中文字拖动的预览不在页面上，由调用方给固定偏移）。
 */
export function createDragGhost(
  chip: HTMLElement,
  x: number,
  y: number,
  grab?: { x: number; y: number },
): DragGhost {
  const box = grab ? null : chip.getBoundingClientRect();
  const offsetX = grab ? grab.x : x - (box?.left ?? 0);
  const offsetY = grab ? grab.y : y - (box?.top ?? 0);
  const ghost = chip.cloneNode(true) as HTMLElement;
  ghost.setAttribute(DRAG_GHOST_ATTR, "");
  ghost.removeAttribute("contenteditable");
  ghost.className = `${chip.className} ${GHOST_CLASS}`;
  ghost.style.transformOrigin = "0 50%";
  const move = (px: number, py: number) => {
    ghost.style.transform = `translate(${px - offsetX}px, ${py - offsetY}px) scale(${DRAG_GHOST_SCALE})`;
  };
  // 先定位再挂上去：否则第一帧落在 (0,0)。
  move(x, y);
  document.body.append(ghost);
  const remove = () => ghost.remove();
  const settle = (target: HTMLElement) => {
    if (prefersReducedMotion()) {
      remove();
      return;
    }
    target.classList.add(LANDING_CLASS);
    const to = target.getBoundingClientRect();
    ghost.style.transition = `transform ${DRAG_SETTLE_MS}ms cubic-bezier(.2,.8,.2,1), box-shadow ${DRAG_SETTLE_MS}ms ease`;
    ghost.style.boxShadow = "none";
    ghost.style.transform = `translate(${to.left}px, ${to.top}px) scale(1)`;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      remove();
      target.classList.remove(LANDING_CLASS);
    };
    ghost.addEventListener("transitionend", finish, { once: true });
    window.setTimeout(finish, DRAG_SETTLE_FALLBACK_MS);
  };
  return { move, settle, remove };
}

export interface DragLoupe {
  /** 按 `caret` 当前位置刷新窗孔内容与位置。 */
  update: (el: HTMLElement, caret: HTMLElement) => void;
  remove: () => void;
}

interface LoupeShell {
  loupe: HTMLDivElement;
  content: HTMLDivElement;
  /** 吸附到 `anchor`（插入光标的视口框）所在行上方并展开。 */
  place: (anchor: DOMRect) => void;
  hide: () => void;
}

/** 窗孔的外壳：chip 拖动的整区放大与文字拖动的「两侧几个字」放大共用同一套外观与定位。 */
function createLoupeShell(): LoupeShell {
  const loupe = document.createElement("div");
  loupe.setAttribute(DRAG_LOUPE_ATTR, "");
  loupe.setAttribute("aria-hidden", "true");
  loupe.className = `${LOUPE_CLASS} ${LOUPE_HIDDEN_CLASS}`;
  loupe.style.width = `${LOUPE_WIDTH_PX}px`;
  loupe.style.height = `${LOUPE_HEIGHT_PX}px`;
  const content = document.createElement("div");
  content.style.position = "absolute";
  content.style.left = "0";
  content.style.top = "0";
  content.style.transformOrigin = "0 0";
  loupe.append(content);
  let shown = false;

  const setShown = (next: boolean) => {
    if (shown === next) return;
    shown = next;
    const [from, to] = next
      ? [LOUPE_HIDDEN_CLASS, LOUPE_SHOWN_CLASS]
      : [LOUPE_SHOWN_CLASS, LOUPE_HIDDEN_CLASS];
    loupe.classList.remove(...from.split(" "));
    loupe.classList.add(...to.split(" "));
  };

  const place = (caretBox: DOMRect) => {
    const anchorX = caretBox.left + caretBox.width / 2;
    const maxLeft = window.innerWidth - LOUPE_WIDTH_PX - LOUPE_VIEWPORT_EDGE_PX;
    const left = Math.min(maxLeft, Math.max(LOUPE_VIEWPORT_EDGE_PX, anchorX - LOUPE_WIDTH_PX / 2));
    const top = Math.max(
      LOUPE_VIEWPORT_EDGE_PX,
      caretBox.top - LOUPE_LINE_GAP_PX - LOUPE_HEIGHT_PX,
    );
    loupe.style.left = `${left}px`;
    loupe.style.top = `${top}px`;
    if (!loupe.isConnected) {
      document.body.append(loupe);
      // 刚挂上时先停在收起态，下一帧再展开，弹出过渡才会生效。
      requestAnimationFrame(() => setShown(true));
      return;
    }
    setShown(true);
  };
  return { loupe, content, place, hide: () => setShown(false) };
}

export function createDragLoupe(): DragLoupe {
  const { loupe, content, place, hide } = createLoupeShell();
  const update = (el: HTMLElement, caret: HTMLElement) => {
    // 指针移出编辑区（松手即取消）时收起窗孔。
    if (!caret.isConnected) {
      hide();
      return;
    }
    const editBox = el.getBoundingClientRect();
    const caretBox = caret.getBoundingClientRect();
    const clone = el.cloneNode(true) as HTMLElement;
    clone.removeAttribute("id");
    clone.removeAttribute("contenteditable");
    clone.removeAttribute("data-testid");
    clone.removeAttribute("role");
    clone.style.width = `${editBox.width}px`;
    clone.style.maxHeight = "none";
    clone.style.overflow = "visible";
    content.replaceChildren(clone);
    // 编辑区可能滚动过；副本不滚动，按内容坐标对齐。
    const cx = caretBox.left + caretBox.width / 2 - editBox.left + el.scrollLeft;
    const cy = caretBox.top + caretBox.height / 2 - editBox.top + el.scrollTop;
    content.style.transform = `translate(${LOUPE_WIDTH_PX / 2 - cx * LOUPE_ZOOM}px, ${
      LOUPE_HEIGHT_PX / 2 - cy * LOUPE_ZOOM
    }px) scale(${LOUPE_ZOOM})`;
    place(caretBox);
  };
  return { update, remove: () => loupe.remove() };
}

/** 只取插入点所在行、两侧各 {@link TEXT_LOUPE_SIDE_CHARS} 个字（按字符而不是 UTF-16 码元截）。 */
function charsAroundCaret(el: HTMLElement, caret: HTMLElement): [string, string] {
  const head = document.createRange();
  head.setStart(el, 0);
  head.setEndBefore(caret);
  const tail = document.createRange();
  tail.setStartAfter(caret);
  tail.setEnd(el, el.childNodes.length);
  const before = head.toString().split(NEWLINE).pop() ?? "";
  const after = tail.toString().split(NEWLINE)[0] ?? "";
  return [
    Array.from(before).slice(-TEXT_LOUPE_SIDE_CHARS).join(""),
    Array.from(after).slice(0, TEXT_LOUPE_SIDE_CHARS).join(""),
  ];
}

/**
 * 选中文字拖动的放大气泡：光标两侧几个字按 {@link LOUPE_ZOOM} 放大，中间是与编辑区里
 * 同款的品牌色插入竖线（「鸿蒙|开源字」）。外壳与 chip 拖动的窗孔是同一个。
 */
export function createTextLoupe(): DragLoupe {
  const { loupe, content, place, hide } = createLoupeShell();
  content.className = TEXT_LOUPE_ROW_CLASS;
  content.style.width = `${LOUPE_WIDTH_PX}px`;
  content.style.height = `${LOUPE_HEIGHT_PX}px`;
  const before = document.createElement("span");
  before.className = TEXT_LOUPE_BEFORE_CLASS;
  const after = document.createElement("span");
  after.className = TEXT_LOUPE_AFTER_CLASS;
  content.append(before, createDropCaret(), after);
  const update = (el: HTMLElement, caret: HTMLElement) => {
    if (!caret.isConnected) {
      hide();
      return;
    }
    const [head, tail] = charsAroundCaret(el, caret);
    before.textContent = head;
    after.textContent = tail;
    const fontPx = Number.parseFloat(window.getComputedStyle(el).fontSize);
    if (Number.isFinite(fontPx)) content.style.fontSize = `${fontPx * LOUPE_ZOOM}px`;
    place(caret.getBoundingClientRect());
  };
  return { update, remove: () => loupe.remove() };
}
