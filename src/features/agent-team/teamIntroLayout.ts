/**
 * 团队页首次进入的开场：几十个角色排成蜂窝铺满画面（中间原大、靠边缩小并往里收，像手表主屏），
 * 从中心一圈圈弹出、不停换表情，最后浮出「开始体验」。这里是排布和动效的纯计算，画在 `TeamIntro.tsx`。
 */
import { scopedLocalStorage } from "../../platform/scopedStorage";
import { STORAGE_KEY } from "../../platform/storage";

/** 格距下限（像素）和角色边长占格距的比例；格子总数封顶，大屏上靠放大格距铺满。 */
export const INTRO_MIN_GAP = 84;
const FACE_RATIO = 0.83;
const MAX_CELLS = 180;
const ROW_HEIGHT = Math.sqrt(3) / 2;
/** 画面还没量出尺寸时按这个排。 */
const FALLBACK_SIZE = { width: 1100, height: 600 };
/** 离边多远开始缩小（占半宽 / 半高的比例），最小缩到多少。 */
const LENS_FLAT = 0.55;
const LENS_MIN_SCALE = 0.25;
const LENS_MARGIN = 20;

export const INTRO_TIMING = {
  /** 整片从放大 + 模糊缩回的时间常数。 */
  zoomTau: 260,
  zoomFrom: 2.4,
  blurFrom: 8,
  blurMs: 500,
  /** 每个角色弹出：中心的延迟、中心到最外圈共拉开多久、随机错开、弹出时长。 */
  popDelay: 80,
  popSpread: 560,
  popJitter: 40,
  popMs: 520,
  /** 多久后浮出标题和按钮。 */
  ctaAt: 1400,
  /** 点「开始」后收拢消失的时长。 */
  leaveMs: 520,
  /** 每隔多久挑几个角色换表情。 */
  swapEvery: 160,
  swapCount: 4,
} as const;

export interface IntroCell {
  x: number;
  y: number;
  /** 离中心第几圈，决定弹出顺序。 */
  ring: number;
}

export interface IntroGrid {
  gap: number;
  faceSize: number;
  cells: IntroCell[];
  maxRing: number;
}

/** 按画面尺寸铺满的蜂窝格（四边各多出一格，靠鱼眼收进来），坐标以画面中心为原点。 */
export function introGrid(width: number, height: number): IntroGrid {
  const w = width > 0 ? width : FALLBACK_SIZE.width;
  const h = height > 0 ? height : FALLBACK_SIZE.height;
  const gap = Math.max(INTRO_MIN_GAP, Math.sqrt((w * h) / (ROW_HEIGHT * MAX_CELLS)));
  const cols = Math.ceil(w / 2 / gap);
  const rows = Math.ceil(h / 2 / (gap * ROW_HEIGHT));
  const cells: IntroCell[] = [];
  for (let r = -rows; r <= rows; r++) {
    const shift = Math.floor(r / 2);
    const last = cols - shift - (r & 1 ? 1 : 0);
    for (let q = -cols - shift; q <= last; q++) {
      cells.push({
        x: gap * (q + r / 2),
        y: gap * r * ROW_HEIGHT,
        ring: Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)),
      });
    }
  }
  const maxRing = Math.max(1, ...cells.map((cell) => cell.ring));
  return { gap, faceSize: gap * FACE_RATIO, cells, maxRing };
}

function squeeze(value: number, half: number): { value: number; scale: number } {
  const n = Math.abs(value) / half;
  if (n <= LENS_FLAT) return { value, scale: 1 };
  const t = Math.min((n - LENS_FLAT) / (1 - LENS_FLAT), 1.5);
  const reach = LENS_FLAT + (1 - LENS_FLAT) * Math.tanh(t) * 0.95;
  return { value: Math.sign(value) * half * reach, scale: Math.max(LENS_MIN_SCALE, 1 - 0.6 * t) };
}

/** 鱼眼：中间大片保持原大，靠近四边时横竖各自往里收、缩小。 */
export function introLens(x: number, y: number, width: number, height: number) {
  const ex = squeeze(x, Math.max(width / 2 - LENS_MARGIN, 1));
  const ey = squeeze(y, Math.max(height / 2 - LENS_MARGIN, 1));
  return { x: ex.value, y: ey.value, scale: Math.min(ex.scale, ey.scale) };
}

/** 带一点回弹的弹出曲线，0 → 1。 */
export function springIn(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return 1 - Math.exp(-6 * t) * Math.cos(9 * t);
}

/** 弹出顺序按占最外圈的比例排，大屏圈数多也在同样时间内弹完。 */
export function popDelay(cell: IntroCell, grid: IntroGrid): number {
  const jitter = Math.abs((cell.x * 7 + cell.y * 3) / grid.gap) % INTRO_TIMING.popJitter;
  return INTRO_TIMING.popDelay + (cell.ring / grid.maxRing) * INTRO_TIMING.popSpread + jitter;
}

/** 「看过开场」按账号记：同一台机器换个账号登录，第一次进团队页也要放开场。 */
export function hasSeenTeamIntro(): boolean {
  try {
    return scopedLocalStorage.getItem(STORAGE_KEY.SE_TEAM_INTRO_SEEN_V1) === "1";
  } catch {
    return true;
  }
}

export function markTeamIntroSeen(): void {
  try {
    scopedLocalStorage.setItem(STORAGE_KEY.SE_TEAM_INTRO_SEEN_V1, "1");
  } catch {
    // 存不下就下次再看一遍开场，不影响使用。
  }
}
