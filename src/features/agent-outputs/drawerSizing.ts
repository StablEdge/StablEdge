/**
 * 产物窗口的宽度规则（纯函数，可单测）：常驻时可拖动调宽，按账号全局记一个宽度。
 *
 * 「对话区」指对话视图根节点（窗口的定位参照）的宽度。窗口常驻时对话区剩余宽度
 * = 对话区 − 窗口宽 − 间隔，不能小于 `CONVERSATION_MIN_WIDTH`；放不下保存的宽度时先缩，
 * 缩到最小宽度仍放不下才退回浮层。窗口固定在物理右侧（产物整组 UI 暂不做 RTL 镜像），
 * 所以拖动和方向键都按屏幕方向：往左变宽。
 */
import { CONVERSATION_MIN_WIDTH } from "../chat-workspace/project-files/constants";
import { ARTIFACT_DRAWER_INSET_PX } from "./drawerConstants";

export const ARTIFACT_DRAWER_DEFAULT_WIDTH_PX = 360;
export const ARTIFACT_DRAWER_MIN_WIDTH_PX = 280;
/** 宽度上限取两者较小：绝对上限，以及对话区宽度的一半。 */
export const ARTIFACT_DRAWER_MAX_WIDTH_CAP_PX = 720;
export const ARTIFACT_DRAWER_MAX_WIDTH_RATIO = 0.5;
/** 窗口右侧到对话区边缘 + 窗口与内容之间的间距；常驻时对话区要让出「窗口宽 + 间隔」。 */
export const ARTIFACT_DRAWER_GAP_PX = ARTIFACT_DRAWER_INSET_PX * 2;
/** 分隔条中线到对话区右边的距离 − 窗口宽：窗口右边距 + 窗口与正文之间间隔的一半。 */
export const ARTIFACT_DRAWER_SPLITTER_GAP_CENTER_PX =
  ARTIFACT_DRAWER_INSET_PX + ARTIFACT_DRAWER_INSET_PX / 2;
/** 对话区至少这么宽，窗口才能以最小宽度常驻。 */
export const ARTIFACT_DRAWER_DOCK_MIN_CONTAINER_PX =
  ARTIFACT_DRAWER_MIN_WIDTH_PX + ARTIFACT_DRAWER_GAP_PX + CONVERSATION_MIN_WIDTH;
/** 分隔条方向键每次调整的宽度。 */
export const ARTIFACT_DRAWER_KEY_STEP_PX = 16;
/** 宽度角标显示占对话区的百分比（界面上不显示像素）。 */
export const ARTIFACT_DRAWER_PERCENT_SCALE = 100;

export const ARTIFACT_DRAWER_RESIZE_KEY = {
  WIDER: "ArrowLeft",
  NARROWER: "ArrowRight",
  MIN: "Home",
  MAX: "End",
} as const;

export function clampArtifactDrawerWidth(width: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, width));
}

/** 保存的宽度（偏好原值）→ 整数 px；缺失或非法时用默认值。 */
export function artifactDrawerWidthFromPref(raw: string | undefined): number {
  const parsed = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return ARTIFACT_DRAWER_DEFAULT_WIDTH_PX;
  return clampArtifactDrawerWidth(
    parsed,
    ARTIFACT_DRAWER_MIN_WIDTH_PX,
    ARTIFACT_DRAWER_MAX_WIDTH_CAP_PX,
  );
}

/** 对话区宽度一半与绝对上限中较小的那个。 */
function widthCapPx(container: number): number {
  return Math.min(ARTIFACT_DRAWER_MAX_WIDTH_CAP_PX, container * ARTIFACT_DRAWER_MAX_WIDTH_RATIO);
}

/** 常驻时窗口最宽能到多少：同时满足上限和对话区剩余最小宽度。可能小于最小宽度（放不下）。 */
export function artifactDrawerDockMaxPx(container: number): number {
  return Math.floor(
    Math.min(widthCapPx(container), container - ARTIFACT_DRAWER_GAP_PX - CONVERSATION_MIN_WIDTH),
  );
}

/** 常驻宽度：保存的宽度夹到当前上限，放不下就缩；缩到最小宽度仍放不下返回 null（退回浮层）。 */
export function artifactDrawerDockWidthPx(container: number, saved: number): number | null {
  const max = artifactDrawerDockMaxPx(container);
  if (max < ARTIFACT_DRAWER_MIN_WIDTH_PX) return null;
  return Math.round(clampArtifactDrawerWidth(saved, ARTIFACT_DRAWER_MIN_WIDTH_PX, max));
}

/**
 * 浮层宽度：沿用保存的宽度，不超过对话区一半、不小于最小宽度；对话区比「最小宽度 + 间隔」
 * 还窄时返回 null，由调用方沿用 `100% − 间隔`。
 */
export function artifactDrawerFloatWidthPx(container: number, saved: number): number | null {
  if (container < ARTIFACT_DRAWER_MIN_WIDTH_PX + ARTIFACT_DRAWER_GAP_PX) return null;
  const capped = Math.max(Math.min(saved, widthCapPx(container)), ARTIFACT_DRAWER_MIN_WIDTH_PX);
  return Math.round(Math.min(capped, container - ARTIFACT_DRAWER_GAP_PX));
}

export interface ArtifactDrawerGeometry {
  /** 对话区放得下常驻窗口（含缩窄后）。 */
  canDock: boolean;
  /** 已固定且放得下。 */
  docked: boolean;
  /** 窗口宽度；null 表示沿用 `100% − 间隔`。 */
  widthPx: number | null;
  /** 拖动 / 方向键的上限（只在常驻时有意义）。 */
  maxPx: number;
  /** 写进 `--artifact-drawer-reserve` 的让位宽度（窗口宽 + 间隔）。 */
  reservePx: number;
}

export function artifactDrawerGeometry(
  container: number,
  saved: number,
  pinned: boolean,
): ArtifactDrawerGeometry {
  const dockWidth = artifactDrawerDockWidthPx(container, saved);
  const canDock = dockWidth !== null;
  const docked = pinned && canDock;
  const widthPx = docked ? dockWidth : artifactDrawerFloatWidthPx(container, saved);
  return {
    canDock,
    docked,
    widthPx,
    maxPx: Math.max(ARTIFACT_DRAWER_MIN_WIDTH_PX, artifactDrawerDockMaxPx(container)),
    reservePx: widthPx === null ? Math.max(0, container) : widthPx + ARTIFACT_DRAWER_GAP_PX,
  };
}

/** 拖动中的宽度：窗口在右侧，指针往左移多少就加宽多少，夹在 [最小, 上限]。 */
export function artifactDrawerDragWidth(
  startWidth: number,
  startX: number,
  clientX: number,
  max: number,
): number {
  return Math.round(
    clampArtifactDrawerWidth(startWidth + startX - clientX, ARTIFACT_DRAWER_MIN_WIDTH_PX, max),
  );
}

/** 分隔条上的按键 → 新宽度；不是调宽的按键返回 null。按屏幕方向，RTL 下也不对调。 */
export function artifactDrawerKeyWidth(key: string, current: number, max: number): number | null {
  const min = ARTIFACT_DRAWER_MIN_WIDTH_PX;
  switch (key) {
    case ARTIFACT_DRAWER_RESIZE_KEY.WIDER:
      return clampArtifactDrawerWidth(current + ARTIFACT_DRAWER_KEY_STEP_PX, min, max);
    case ARTIFACT_DRAWER_RESIZE_KEY.NARROWER:
      return clampArtifactDrawerWidth(current - ARTIFACT_DRAWER_KEY_STEP_PX, min, max);
    case ARTIFACT_DRAWER_RESIZE_KEY.MIN:
      return min;
    case ARTIFACT_DRAWER_RESIZE_KEY.MAX:
      return max;
    default:
      return null;
  }
}

/** 窗口宽度占对话区的整数百分比（角标与 aria-valuetext 用）。 */
export function artifactDrawerWidthPercent(width: number, container: number): number {
  if (container <= 0) return 0;
  return Math.round((width / container) * ARTIFACT_DRAWER_PERCENT_SCALE);
}
