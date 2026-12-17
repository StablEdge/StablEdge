/**
 * 浮层「限制在所属面板内」（Q-286-10，用户 02:40 定）。
 *
 * 面板（对话列、编辑器栏等）的根元素带 `data-overlay-panel`。从面板里弹出的浮层声明
 * `within="panel"` 后，定位边界取这个面板的矩形：宽度最多等于面板宽减两侧留白，
 * 左右在面板内平移，太窄就缩宽、内容换行或滚动，不伸到面板外，也就碰不到旁边的内置浏览器。
 * 找不到面板时退回整个窗口。
 *
 * 入口：`OverlayShell` 系列、`PopoverShell` 的 `within` 选项；自己算位置的浮层用 `overlayPanelBounds`。
 * 对话区的浮层必须声明（`browserAvoidance.architecture.test.ts` R6）。
 */

/** 面板根元素上的标记。 */
export const OVERLAY_PANEL_ATTR = "data-overlay-panel";
/** 浮层离面板左右边的最小留白。 */
export const OVERLAY_PANEL_MARGIN_PX = 8;

export type OverlayWithin = "panel";

/** 放在面板根元素上。 */
export const overlayPanelProps = { [OVERLAY_PANEL_ATTR]: "" } as const;

export interface OverlayBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 从锚点（触发按钮、选区所在元素）往上找所属面板。 */
export function resolveOverlayPanel(anchor: Element | null | undefined): HTMLElement | null {
  return (anchor?.closest(`[${OVERLAY_PANEL_ATTR}]`) as HTMLElement | null | undefined) ?? null;
}

function viewportBounds(): OverlayBounds {
  return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
}

/** 锚点所属面板在视口里的矩形（和视口取交集）；找不到面板就是整个视口。 */
export function overlayPanelBounds(anchor: Element | null | undefined): OverlayBounds {
  const viewport = viewportBounds();
  const panel = resolveOverlayPanel(anchor);
  if (!panel) return viewport;
  const rect = panel.getBoundingClientRect();
  const left = Math.max(viewport.left, rect.left);
  const top = Math.max(viewport.top, rect.top);
  const right = Math.min(viewport.width, rect.right);
  const bottom = Math.min(viewport.height, rect.bottom);
  if (right - left < 1 || bottom - top < 1) return viewport;
  return { left, top, width: right - left, height: bottom - top };
}

interface AnchorBox {
  left: number;
  right: number;
}

/**
 * 按对齐方式算浮层在面板内的最大宽度。antd 的 placement 不会自己在面板内平移，
 * 所以按对齐边量可用空间：右对齐往左伸，最多伸到面板左边；左对齐往右伸；居中两边取小的。
 */
export function overlayMaxWidthWithin(
  placement: string | undefined,
  anchor: AnchorBox,
  panel: OverlayBounds,
  margin = OVERLAY_PANEL_MARGIN_PX,
): number {
  const panelLeft = panel.left + margin;
  const panelRight = panel.left + panel.width - margin;
  const whole = panelRight - panelLeft;
  const side = placement ?? "top";
  let room: number;
  if (/^(top|bottom)Right$|^(top|bottom)-end$/.test(side)) {
    room = anchor.right - panelLeft;
  } else if (/^(top|bottom)Left$|^(top|bottom)-start$/.test(side)) {
    room = panelRight - anchor.left;
  } else if (/^left/.test(side)) {
    room = anchor.left - panelLeft;
  } else if (/^right/.test(side)) {
    room = panelRight - anchor.right;
  } else {
    const center = (anchor.left + anchor.right) / 2;
    room = 2 * Math.min(center - panelLeft, panelRight - center);
  }
  return Math.max(0, Math.floor(Math.min(whole, room)));
}
