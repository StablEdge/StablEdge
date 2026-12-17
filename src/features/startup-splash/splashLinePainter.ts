/**
 * `#splash-lines` 那块 canvas：老标志的线条和格线（说明第三节第 4 层）。
 * 只管形状和透明度，最后统一用 source-in 上主题前景色。
 * 格线不用 createLinearGradient：真 WebView2 冷启动下首次用渐变填充约 0.2s 后会卡 83ms，
 * 改成把两端透明的小图（N×1、1×N）用 drawImage 拉到线的长度（说明第六节）。
 */
import {
  SPLASH_BEAK_ROW,
  SPLASH_GRID_ALPHA,
  SPLASH_GRID_FADE,
  SPLASH_GRID_GROW_SHARE,
  SPLASH_GRID_H,
  SPLASH_GRID_MIN_DEV_PX,
  SPLASH_GRID_ORDER,
  SPLASH_GRID_STAGGER,
  SPLASH_GRID_STRIP_PX,
  SPLASH_GRID_V,
  SPLASH_HAIR_CSS_PX,
  SPLASH_MARGIN_CELLS,
  SPLASH_MARK_CELLS,
  SPLASH_TIMELINE,
  SPLASH_VISIBLE_EPSILON,
} from "./splashConstants";
import { clamp01, ease, seg } from "./splashCells";
import type { SplashLayout } from "./splashGeometry";
import {
  OLD_SWALLOW_BEAK_Y,
  OLD_SWALLOW_DASH_OVERLAP,
  OLD_SWALLOW_PATH,
  OLD_SWALLOW_WIDTH,
} from "./splashOldSwallow";

const SVG_NS = "http://www.w3.org/2000/svg";

function pathLength(d: string): number {
  const el = document.createElementNS(SVG_NS, "path");
  el.setAttribute("d", d);
  return typeof el.getTotalLength === "function" ? el.getTotalLength() : 0;
}

/** 中间不透明、两端各占 SPLASH_GRID_FADE 平滑渐隐的一条小图。 */
function makeStrip(vertical: boolean): HTMLCanvasElement | null {
  const n = SPLASH_GRID_STRIP_PX;
  const strip = document.createElement("canvas");
  strip.width = vertical ? 1 : n;
  strip.height = vertical ? n : 1;
  const ctx = strip.getContext("2d");
  if (!ctx) return null;
  const data = ctx.createImageData(strip.width, strip.height);
  for (let i = 0; i < n; i++) {
    const e = Math.min(1, Math.min(i + 0.5, n - i - 0.5) / n / SPLASH_GRID_FADE);
    data.data[i * 4 + 3] = Math.round(255 * e * e * (3 - 2 * e));
  }
  ctx.putImageData(data, 0, 0);
  return strip;
}

export class SplashLinePainter {
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly mask: HTMLCanvasElement;
  private readonly maskCtx: CanvasRenderingContext2D | null;
  private readonly stripH: HTMLCanvasElement | null;
  private readonly stripV: HTMLCanvasElement | null;
  private path: Path2D | null = null;
  private pathLen = 0;
  private layout: SplashLayout | null = null;
  private lineProgress = -1;

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d");
    this.mask = document.createElement("canvas");
    this.maskCtx = this.ctx ? this.mask.getContext("2d") : null;
    this.stripH = this.ctx ? makeStrip(false) : null;
    this.stripV = this.ctx ? makeStrip(true) : null;
    if (this.ctx && typeof Path2D === "function") {
      this.path = new Path2D(OLD_SWALLOW_PATH);
      this.pathLen = pathLength(OLD_SWALLOW_PATH);
    }
  }

  resize(layout: SplashLayout): void {
    this.layout = layout;
    this.canvas.width = this.mask.width = layout.canvasDevPx;
    this.canvas.height = this.mask.height = layout.canvasDevPx;
    this.lineProgress = -1;
  }

  /** 画 t 时刻的线条和格线；ink 是主题前景色（CSS 颜色串）。 */
  render(t: number, ink: string): void {
    const { ctx, layout } = this;
    if (!ctx || !layout) return;
    const size = layout.canvasDevPx;
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, size, size);
    let drawn = this.renderLine(t);
    drawn = this.renderGrid(t) || drawn;
    ctx.globalAlpha = 1;
    if (!drawn) return;
    ctx.globalCompositeOperation = "source-in";
    ctx.fillStyle = ink;
    ctx.fillRect(0, 0, size, size);
    ctx.globalCompositeOperation = "source-over";
  }

  private renderLine(t: number): boolean {
    const ctx = this.ctx;
    const progress = seg(SPLASH_TIMELINE.lineDraw, t);
    const alpha = 1 - seg(SPLASH_TIMELINE.lineOut, t);
    if (!ctx || progress <= 0 || alpha <= SPLASH_VISIBLE_EPSILON) return false;
    this.drawLineMask(progress);
    ctx.globalAlpha = alpha;
    ctx.drawImage(this.mask, 0, 0);
    return true;
  }

  /** 描边减去填充，只留剪影外沿；progress < 1 时用虚线从嘴尖往两头各画一半。 */
  private drawLineMask(progress: number): void {
    const { maskCtx: mc, layout, path } = this;
    if (progress === this.lineProgress || !mc || !layout || !path) return;
    this.lineProgress = progress;
    mc.globalCompositeOperation = "source-over";
    mc.clearRect(0, 0, this.mask.width, this.mask.height);
    mc.save();
    const cell = layout.cellDevPx;
    const scale = (SPLASH_MARK_CELLS * cell) / OLD_SWALLOW_WIDTH;
    mc.translate(SPLASH_MARGIN_CELLS * cell, (SPLASH_MARGIN_CELLS + SPLASH_BEAK_ROW) * cell);
    mc.scale(scale, scale);
    mc.translate(0, -OLD_SWALLOW_BEAK_Y);
    mc.lineWidth = (2 * SPLASH_HAIR_CSS_PX * layout.dpr) / scale;
    mc.lineJoin = "round";
    if (progress < 1 && this.pathLen > 0) {
      const half = (this.pathLen * progress) / 2;
      mc.setLineDash([
        half,
        this.pathLen - 2 * half,
        half + OLD_SWALLOW_DASH_OVERLAP,
        this.pathLen,
      ]);
    }
    mc.stroke(path);
    mc.globalCompositeOperation = "destination-out";
    mc.fill(path);
    mc.restore();
  }

  private renderGrid(t: number): boolean {
    const { ctx, layout } = this;
    const { gridIn, gridOut } = SPLASH_TIMELINE;
    const grow = clamp01((t - gridIn[0]) / (gridIn[1] - gridIn[0]));
    const alpha = (1 - seg(gridOut, t)) * SPLASH_GRID_ALPHA;
    if (!ctx || !layout || grow <= 0 || alpha <= SPLASH_VISIBLE_EPSILON) return false;
    const cell = layout.cellDevPx;
    const origin = SPLASH_MARGIN_CELLS * cell;
    const far = origin + SPLASH_MARK_CELLS * cell;
    const width = Math.max(1, Math.round(layout.dpr));
    const { vMul, hMul, hAdd, mod, span } = SPLASH_GRID_ORDER;
    ctx.globalAlpha = alpha;
    for (let k = 1; k < SPLASH_MARK_CELLS; k++) {
      const pos = origin + k * cell;
      const v = SPLASH_GRID_V[k - 1];
      const h = SPLASH_GRID_H[k - 1];
      const vGrow = this.growAt(grow, ((k * vMul) % mod) / span);
      const hGrow = this.growAt(grow, ((k * hMul + hAdd) % mod) / span);
      this.gridLine(true, pos, origin - v[0] * cell, far + v[1] * cell, width, vGrow);
      this.gridLine(false, pos, origin - h[0] * cell, far + h[1] * cell, width, hGrow);
    }
    return true;
  }

  private growAt(grow: number, order: number): number {
    return ease((grow - SPLASH_GRID_STAGGER * order) / SPLASH_GRID_GROW_SHARE);
  }

  /** 一条格线从中间往两头长出来；a、b 是两端（设备像素）。 */
  private gridLine(
    vertical: boolean,
    pos: number,
    a: number,
    b: number,
    width: number,
    grow: number,
  ): void {
    const mid = (a + b) / 2;
    const half = ((b - a) / 2) * grow;
    const from = mid - half;
    const len = 2 * half;
    const n = SPLASH_GRID_STRIP_PX;
    if (!this.ctx || len < SPLASH_GRID_MIN_DEV_PX) return;
    if (vertical && this.stripV) this.ctx.drawImage(this.stripV, 0, 0, 1, n, pos, from, width, len);
    if (!vertical && this.stripH)
      this.ctx.drawImage(this.stripH, 0, 0, n, 1, from, pos, len, width);
  }
}
