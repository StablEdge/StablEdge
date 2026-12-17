import { useCallback, useEffect, useRef } from "react";
import type { IBuffer, IDisposable, Terminal } from "@xterm/xterm";

/** 只读 xterm 的回滚行数；「展开到真实高度」的行数也以它封顶。 */
export const LIVE_TERMINAL_SCROLLBACK = 2000;

/** xterm 把画面元素高度设为 rows × 单元格高度，量它即可得到行高。 */
const XTERM_SCREEN_SELECTOR = ".xterm-screen";

/**
 * tail 模式宿主比裁切区多出的行数：一行容纳光标所在的空行，再多一行抵消
 * xterm 单元格与 CSS 行高（`lh`）不一致时的取整差，贴底后上方不留空隙。
 */
const TAIL_SPARE_ROWS = 2;

/**
 * fixed：高度由调用方的 class 决定（默认，其它调用方不变）。
 * tail：裁切区高度仍由 class 决定，宿主多出一行并按末行上移，最新一行有效输出贴底，
 *   末尾空着的光标行落到裁切区外。
 * fit：高度跟随已输出的行数，没有内部滚动；末尾空着的光标行同样不占位。
 */
export type LiveTerminalLayoutMode = "fixed" | "tail" | "fit";

export type LayoutBuffer = Pick<IBuffer, "baseY" | "cursorY" | "viewportY" | "length" | "getLine">;

export type LayoutTerminal = Pick<
  Terminal,
  "rows" | "element" | "buffer" | "onWriteParsed" | "onResize" | "onScroll"
>;

export interface LayoutStyle {
  /** 裁切容器高度；空串表示交回 class。 */
  clipHeight: string;
  /** xterm 宿主高度（FitAddon 按它算 rows）；空串表示撑满裁切容器。 */
  hostHeight: string;
  /** xterm 宿主的 top 偏移；空串表示贴顶。 */
  hostTop: string;
}

const NO_STYLE: LayoutStyle = { clipHeight: "", hostHeight: "", hostTop: "" };

function lineHasContent(buffer: LayoutBuffer, y: number): boolean {
  return (buffer.getLine(y)?.translateToString(true) ?? "").length > 0;
}

/** 最后一行已输出内容的绝对行号：至少到光标行；光标被上移、下方仍有内容时取更下方。 */
export function lastContentRow(buffer: LayoutBuffer): number {
  const cursorRow = buffer.baseY + buffer.cursorY;
  for (let y = buffer.length - 1; y > cursorRow; y -= 1) {
    if (lineHasContent(buffer, y)) return y;
  }
  return cursorRow;
}

function px(value: number): string {
  return `${Math.ceil(value)}px`;
}

/** fit：宿主行数 = 已输出行数；末行为空（光标行）时裁切区少露一行。 */
export function planFit(buffer: LayoutBuffer, cell: number): LayoutStyle {
  const last = lastContentRow(buffer);
  const hostRows = Math.min(last + 1, LIVE_TERMINAL_SCROLLBACK);
  const trailingBlank = hostRows > 1 && !lineHasContent(buffer, last);
  const visibleRows = trailingBlank ? hostRows - 1 : hostRows;
  return { clipHeight: px(visibleRows * cell), hostHeight: px(hostRows * cell), hostTop: "" };
}

/** 画面里从顶到最后一行有效输出的行数（末尾空行——通常是光标行——不计）。 */
export function filledViewportRows(buffer: LayoutBuffer, terminalRows: number): number {
  for (let row = terminalRows - 1; row >= 0; row -= 1) {
    if (lineHasContent(buffer, buffer.viewportY + row)) return row + 1;
  }
  return 0;
}

/**
 * tail：宿主比裁切区高出几行，上移到最后一行有效输出贴底，末尾的空光标行落在裁切区外。
 * 内容不足一屏时不上移，短输出仍从顶部排起。
 */
export function planTail(
  buffer: LayoutBuffer,
  terminalRows: number,
  clipHeight: number,
  cell: number,
): LayoutStyle {
  const hostHeight = Math.ceil(clipHeight + TAIL_SPARE_ROWS * cell);
  // 刚从展开切回预览时 rows 还是展开时的大数，等 FitAddon 缩到宿主高度后再算偏移。
  const settled = terminalRows <= Math.floor(hostHeight / cell);
  const filled = settled ? filledViewportRows(buffer, terminalRows) : 0;
  const top = Math.min(0, Math.floor(clipHeight - filled * cell));
  return { clipHeight: "", hostHeight: `${hostHeight}px`, hostTop: top === 0 ? "" : `${top}px` };
}

export function measureCellHeight(term: Pick<Terminal, "rows" | "element">): number {
  const screen = term.element?.querySelector<HTMLElement>(XTERM_SCREEN_SELECTOR);
  if (!screen || term.rows <= 0) return 0;
  const height = Number.parseFloat(screen.style.height) || screen.offsetHeight;
  return height > 0 ? height / term.rows : 0;
}

function applyStyle(clip: HTMLElement, host: HTMLElement, style: LayoutStyle): void {
  if (clip.style.height !== style.clipHeight) clip.style.height = style.clipHeight;
  if (host.style.height !== style.hostHeight) host.style.height = style.hostHeight;
  if (host.style.top !== style.hostTop) host.style.top = style.hostTop;
}

/**
 * 按模式直接改裁切容器与 xterm 宿主的 style（不走 React 状态，输出再快也不重渲染）。
 * 宿主高度变化后由 ResizeObserver + FitAddon 重新算 rows，rows 变化（onResize）再回到
 * 这里，收敛到「rows = 已输出行数」（fit）或「rows = 裁切区行数 + 1」（tail）。
 * 重排合并到下一帧：xterm 在 resize 后才更新画面尺寸，同步量会拿到旧行高。
 * 返回的函数供字号变化等外部时机手动重排。
 */
export function useLiveTerminalLayout(
  term: LayoutTerminal | null,
  clip: HTMLElement | null,
  host: HTMLElement | null,
  mode: LiveTerminalLayoutMode,
): () => void {
  const frameRef = useRef<number | undefined>(undefined);

  const relayoutNow = useCallback(() => {
    if (!clip || !host) return;
    if (mode === "fixed" || !term) {
      applyStyle(clip, host, NO_STYLE);
      return;
    }
    const cell = measureCellHeight(term);
    if (cell <= 0) return;
    const buffer = term.buffer.active;
    if (mode === "fit") {
      applyStyle(clip, host, planFit(buffer, cell));
      return;
    }
    if (clip.style.height) clip.style.height = "";
    applyStyle(clip, host, planTail(buffer, term.rows, clip.clientHeight, cell));
  }, [term, clip, host, mode]);

  const relayout = useCallback(() => {
    if (frameRef.current !== undefined) return;
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = undefined;
      relayoutNow();
    });
  }, [relayoutNow]);

  useEffect(() => {
    relayoutNow();
    if (!term || mode === "fixed") return undefined;
    const subscriptions: IDisposable[] = [
      term.onWriteParsed(relayout),
      term.onResize(relayout),
      term.onScroll(relayout),
    ];
    return () => {
      subscriptions.forEach((subscription) => subscription.dispose());
      if (frameRef.current !== undefined) window.cancelAnimationFrame(frameRef.current);
      frameRef.current = undefined;
    };
  }, [term, mode, relayout, relayoutNow]);

  return relayout;
}
