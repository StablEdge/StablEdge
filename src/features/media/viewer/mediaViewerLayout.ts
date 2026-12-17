/**
 * 查看器版式：顶部文件名行 + 舞台 + 工具栏行，三者是同一列里的相邻行。
 * 工具栏行不在舞台里，图片怎么变都不影响它；舞台只占剩下的高度，图片在里面适配。
 */
import {
  MEDIA_NAV_BUTTON_PX,
  MEDIA_NAV_EDGE_PX,
  MEDIA_NAV_HOT_ZONE_MIN_PX,
  MEDIA_NAV_HOT_ZONE_RATIO,
  MEDIA_NAV_PAIR_GAP_PX,
  type MediaToolbarPlacement,
} from "./mediaViewerConstants";

/** 工具栏里的菜单锚点：在按钮朝图片一侧的边上；`end` 对齐按钮右缘。 */
export function toolbarMenuAnchor(
  rect: DOMRect,
  placement: MediaToolbarPlacement,
  align: "start" | "end" = "start",
): { x: number; y: number } {
  return {
    x: align === "start" ? rect.left : rect.right,
    y: placement === "bottom" ? rect.top : rect.bottom,
  };
}

/** 顶部文件名行：只放文字，居中。 */
export const MEDIA_TITLE_ROW_CLASS =
  "flex h-10 shrink-0 items-center justify-center gap-3 px-4 text-on-scrim";
/** 舞台：吃掉剩余高度；左右留边，上下由文件名行和工具栏行让出。 */
export const MEDIA_STAGE_CLASS = "relative flex min-h-0 flex-1 items-center justify-center px-4";
/**
 * 工具栏行：整行都是遮罩留白，工具栏在中间（与舞台同为 `px-4`，所以和图片水平居中对齐）。
 * `relative z-20`：跟随图片上移时压在舞台之上，不被舞台里的箭头层盖住。
 */
export const MEDIA_TOOLBAR_ROW_CLASS = "relative z-20 flex shrink-0 justify-center px-4";
/**
 * 工具栏行的上下内边距（Tailwind 默认 spacing 档位）：
 * - 底部放置：`pt-4`（16px）是工具栏与图片下缘的间距——中等偏宽，图与工具栏分得开又仍成一组；
 *   跟随图片上移时（`mediaToolbarLiftPx`）这段间距原样保留。`pb-6`（24px）是工具栏退到
 *   底部时离窗口底边的距离，比图片间距再宽一档，避免视觉上「掉出」窗口。
 * - 顶部放置：上方是文件名行，`pt-3`（12px）即可；下方离图片同样 `pb-4`（16px）。
 */
export const MEDIA_TOOLBAR_ROW_PADDING_CLASS = {
  bottom: "pt-4 pb-6",
  top: "pt-3 pb-4",
} as const satisfies Record<MediaToolbarPlacement, string>;

/** 工具栏行的完整 class（按位置带上下留白）。 */
export function mediaToolbarRowClass(placement: MediaToolbarPlacement): string {
  return `${MEDIA_TOOLBAR_ROW_CLASS} ${MEDIA_TOOLBAR_ROW_PADDING_CLASS[placement]}`;
}

/**
 * 工具栏（底部放置时）向上移多少像素，才能贴在图片下缘之下。
 *
 * 舞台已经把工具栏行的高度让出去，图片在舞台里垂直居中，所以图片下方的空白正好是
 * `(舞台高 - 图片显示高) / 2`；把工具栏上移这么多，它与图片的间距就是行的 `pt-4`。
 * 图片（大图、放大或旋转后）高到占满舞台时空白为 0，工具栏就停在底部固定位置。
 * 舞台还没量到尺寸、或图片尺寸未知时不移动。结果取整，避免亚像素抖动。
 */
export function mediaToolbarLiftPx(stageHeight: number, imageHeight: number | null): number {
  if (stageHeight <= 0 || imageHeight === null) return 0;
  return Math.max(0, Math.round((stageHeight - imageHeight) / HALF));
}
/** 工具栏：单行不换行；放不下时由「更多」收起右侧动作组。 */
export const MEDIA_TOOLBAR_CLASS =
  "flex max-w-full flex-nowrap items-center gap-1 overflow-hidden rounded-xl border border-line bg-surface-elevated/95 p-1 shadow-lg backdrop-blur";

const HALF = 2;

export type MediaNavSide = "prev" | "next";

/** 左右箭头的几何：舞台宽度、每侧悬停热区宽度、两个箭头的 left（相对舞台左缘）。 */
export interface MediaNavGeometry {
  frameWidth: number;
  zone: number;
  prevLeft: number;
  nextLeft: number;
}

/**
 * 箭头固定在舞台左右两侧，只由舞台宽度决定，与当前图片的尺寸、缩放和平移都无关：
 * 切图时箭头不动，在原位置连点「下一张」不会点到遮罩留白而关掉查看器。
 * 左箭头离舞台左缘、右箭头离舞台右缘各 `MEDIA_NAV_EDGE_PX`；舞台很窄时右箭头
 * 至少在左箭头右侧 `MEDIA_NAV_PAIR_GAP_PX`，两个不重叠。
 */
export function mediaNavGeometry(frameWidth: number): MediaNavGeometry {
  const width = Math.max(0, frameWidth);
  const zone = Math.max(
    width * MEDIA_NAV_HOT_ZONE_RATIO,
    MEDIA_NAV_HOT_ZONE_MIN_PX,
    MEDIA_NAV_EDGE_PX + MEDIA_NAV_BUTTON_PX,
  );
  const prevLeft = MEDIA_NAV_EDGE_PX;
  const nextLeft = Math.max(
    prevLeft + MEDIA_NAV_BUTTON_PX + MEDIA_NAV_PAIR_GAP_PX,
    width - MEDIA_NAV_EDGE_PX - MEDIA_NAV_BUTTON_PX,
  );
  return { frameWidth: width, zone, prevLeft, nextLeft };
}

/**
 * 指针（相对舞台左缘的 x）落在哪一侧的热区：舞台左右各一块，宽 `zone`，从舞台边缘向内，
 * 至少盖住整个箭头。热区只控制箭头加强显示，不拦截点击；舞台很窄、两块重叠时以中线分开。
 */
export function mediaNavSideAt(geometry: MediaNavGeometry, x: number): MediaNavSide | null {
  const center = geometry.frameWidth / HALF;
  if (x < center) return x < geometry.zone ? "prev" : null;
  return x > geometry.frameWidth - geometry.zone ? "next" : null;
}
