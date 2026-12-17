/**
 * 启动动画的播放控制（原型第三～五节搬过来）。视频由浏览器在别的线程解码合成，JS 每帧只改
 * 视频层透明度、重画线条格线、给格子换档；时钟用 requestVideoFrameCallback 的 mediaTime 校准。
 *
 * 退路（说明第五节）：视频加载失败 / 不让自动播放 / 没有 requestVideoFrameCallback /
 * 等第一帧超过 500ms → 跳过第一幕，从画线开始；播到一半卡住超过 250ms → 视频 200ms 淡掉，从线条接着走。
 * 不再要帧时必须撤掉视频帧请求，原因见 splashVideoFrame.ts。
 */
import {
  SPLASH_FIELD_DROP_FADE_MS,
  SPLASH_FIELD_DROP_SETTLE_MS,
  SPLASH_FIELD_STATE,
  SPLASH_FIRST_FRAME_TIMEOUT_MS,
  SPLASH_FILL_LEVELS,
  SPLASH_MODE,
  SPLASH_PHASE,
  SPLASH_REDUCED_FADE_MS,
  SPLASH_STALL_S,
  SPLASH_STATIC_FADE_MS,
  SPLASH_TIMELINE,
  SPLASH_VIDEO_DURATION_S,
  SPLASH_VIDEO_TAIL_S,
  SPLASH_VISIBLE_EPSILON,
  type SplashFieldState,
  type SplashMode,
  type SplashPhase,
} from "./splashConstants";
import { SPLASH_CELLS, cellLevel, seg } from "./splashCells";
import { computeSplashLayout, coversView, fieldRect, type SplashRect } from "./splashGeometry";
import { SplashLinePainter } from "./splashLinePainter";
import { SPLASH_VIDEO } from "./splashVideo";
import { VideoFrameRequest, supportsVideoFrames, type VideoFrameMeta } from "./splashVideoFrame";

export type SplashElements = {
  root: HTMLElement;
  field: HTMLElement;
  video: HTMLVideoElement;
  canvas: HTMLCanvasElement;
  /** 新标志 8×8 格的容器，以及里面 31 个格子（顺序同 SPLASH_CELLS）。 */
  mark: HTMLElement;
  cells: readonly HTMLElement[];
};

const MS_PER_S = 1000;

/** 跳过第一幕的原因，写在根节点 data-splash-drop 上（排查与测试用）。 */
export const SPLASH_DROP_REASON = {
  ERROR: "error",
  AUTOPLAY: "autoplay",
  NO_RVFC: "no-rvfc",
  TIMEOUT: "timeout",
  STALL: "stall",
} as const;
export type SplashDropReason = (typeof SPLASH_DROP_REASON)[keyof typeof SPLASH_DROP_REASON];

export type SplashStats = {
  firstFrameMs: number | null;
  frameGapsMs: number[];
  dropReason: SplashDropReason | null;
};

/** 根节点的 class：流光、整体淡入、视频盖不满时四边虚化。CSS 在 startupSplash.css。 */
export const SPLASH_CLASS = {
  WAITING: "is-waiting",
  STATIC: "is-static",
  FEATHER: "is-feather",
} as const;

export class SplashPlayer {
  readonly stats: SplashStats = { firstFrameMs: null, frameGapsMs: [], dropReason: null };
  private readonly painter: SplashLinePainter;
  private readonly levels: number[];
  private readonly frames: VideoFrameRequest;
  private raf = 0;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private startAt = 0;
  private askedAt = 0;
  private live = { on: false, started: false, mediaT: 0, token: 0 };
  private fieldFading = false;
  private destroyed = false;

  constructor(
    private readonly els: SplashElements,
    private readonly mode: SplashMode,
    private readonly getInk: () => string,
    /** 落版：首次启动和登录后的等待是流光开始，减少动态效果是标志淡入完。只报一次。 */
    private readonly onSettled: () => void = () => {},
  ) {
    this.painter = new SplashLinePainter(els.canvas);
    this.levels = els.cells.map(() => -1);
    this.frames = new VideoFrameRequest(els.video);
    this.onVideoError = this.onVideoError.bind(this);
  }

  start(): void {
    this.relayout();
    if (this.mode !== SPLASH_MODE.FULL) {
      this.startStill();
      return;
    }
    this.setPhase(SPLASH_PHASE.PLAYING);
    this.render(0, false);
    const video = this.els.video;
    if (!supportsVideoFrames(video)) {
      this.dropField(SPLASH_DROP_REASON.NO_RVFC);
      return;
    }
    this.live = { on: true, started: false, mediaT: 0, token: this.live.token + 1 };
    this.setField(SPLASH_FIELD_STATE.PLAYING);
    const token = this.live.token;
    video.addEventListener("error", this.onVideoError);
    video.src = SPLASH_VIDEO.src;
    this.askedAt = performance.now();
    this.askVideoFrame(token);
    const played = video.play();
    if (played && typeof played.catch === "function") {
      played.catch(() => {
        if (token === this.live.token && this.live.on && !this.live.started)
          this.dropField(SPLASH_DROP_REASON.AUTOPLAY);
      });
    }
    this.later(() => {
      if (token === this.live.token && !this.live.started)
        this.dropField(SPLASH_DROP_REASON.TIMEOUT);
    }, SPLASH_FIRST_FRAME_TIMEOUT_MS);
  }

  /** 窗口大小变了：重新摆位置，不换档。 */
  relayout(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const layout = computeSplashLayout(w, h, window.devicePixelRatio || 1);
    box(this.els.canvas, layout.canvas);
    this.painter.resize(layout);
    box(this.els.mark, layout.mark);
    this.els.cells.forEach((el, i) => {
      const cell = SPLASH_CELLS[i];
      box(el, {
        x: cell.col * layout.cellCss,
        y: cell.row * layout.cellCss,
        w: layout.cellCss,
        h: layout.cellCss,
      });
    });
    if (this.mode !== SPLASH_MODE.FULL) return;
    const rect = fieldRect(layout, SPLASH_VIDEO);
    box(this.els.field, rect);
    this.els.root.classList.toggle(SPLASH_CLASS.FEATHER, !coversView(rect, w, h));
  }

  destroy(): void {
    this.destroyed = true;
    this.live.on = false;
    this.live.token++;
    cancelAnimationFrame(this.raf);
    this.frames.stop();
    this.timers.forEach((id) => clearTimeout(id));
    this.timers = [];
    const video = this.els.video;
    video.removeEventListener("error", this.onVideoError);
    video.pause();
    if (video.getAttribute("src")) {
      video.removeAttribute("src");
      video.load();
    }
  }

  private startStill(): void {
    this.render(SPLASH_TIMELINE.end, false);
    const reduced = this.mode === SPLASH_MODE.REDUCED;
    const fade = reduced ? SPLASH_REDUCED_FADE_MS : SPLASH_STATIC_FADE_MS;
    this.els.root.style.setProperty("--splash-fade-ms", `${fade}ms`);
    this.els.root.classList.add(SPLASH_CLASS.STATIC);
    this.setField(SPLASH_FIELD_STATE.NONE);
    this.setPhase(SPLASH_PHASE.STILL);
    this.later(() => (reduced ? this.onSettled() : this.startWaiting()), fade);
  }

  private startWaiting(): void {
    this.frames.stop();
    this.setPhase(SPLASH_PHASE.WAITING);
    this.els.root.classList.add(SPLASH_CLASS.WAITING);
    this.onSettled();
  }

  private onVideoError(): void {
    if (this.live.on) this.dropField(SPLASH_DROP_REASON.ERROR);
  }

  private askVideoFrame(token: number): void {
    this.frames.ask((now, meta) => this.onVideoFrame(token, now, meta));
  }

  private onVideoFrame(token: number, now: number, meta: VideoFrameMeta): void {
    if (token !== this.live.token || !this.live.on) return;
    this.live.mediaT = meta.mediaTime;
    if (!this.live.started) {
      this.live.started = true;
      this.stats.firstFrameMs = performance.now() - this.askedAt;
      this.tickFrom(meta.mediaTime);
    } else {
      this.startAt = now - meta.mediaTime * MS_PER_S;
    }
    if (!this.els.video.ended) this.askVideoFrame(token);
  }

  private tickFrom(from: number): void {
    cancelAnimationFrame(this.raf);
    this.startAt = performance.now() - from * MS_PER_S;
    let last = 0;
    const tick = (now: number) => {
      if (this.destroyed) return;
      const t = Math.max(from, (now - this.startAt) / MS_PER_S);
      if (last) this.stats.frameGapsMs.push(now - last);
      last = now;
      const stalled =
        this.live.on &&
        this.live.mediaT < SPLASH_VIDEO_DURATION_S - SPLASH_VIDEO_TAIL_S &&
        t - this.live.mediaT > SPLASH_STALL_S;
      if (stalled) {
        this.dropField(SPLASH_DROP_REASON.STALL);
        return;
      }
      if (t >= SPLASH_TIMELINE.end) {
        this.render(SPLASH_TIMELINE.end, this.live.on);
        this.startWaiting();
        return;
      }
      this.render(t, this.live.on);
      this.raf = requestAnimationFrame(tick);
    };
    tick(performance.now());
  }

  /** 不要第一幕了：屏幕上可能还挂着停住的画面，200ms 淡掉，从老标志的线条开始。 */
  private dropField(reason: SplashDropReason): void {
    if (this.destroyed) return;
    cancelAnimationFrame(this.raf);
    this.live.on = false;
    this.live.token++;
    this.stats.dropReason = reason;
    this.frames.stop();
    this.els.video.pause();
    this.setField(SPLASH_FIELD_STATE.DROPPED);
    this.els.root.dataset.splashDrop = reason;
    const field = this.els.field;
    this.fieldFading = true;
    field.style.transition = `opacity ${SPLASH_FIELD_DROP_FADE_MS}ms linear`;
    field.style.opacity = "0";
    this.later(() => {
      this.fieldFading = false;
      field.style.transition = "";
      field.style.visibility = "hidden";
    }, SPLASH_FIELD_DROP_FADE_MS + SPLASH_FIELD_DROP_SETTLE_MS);
    this.tickFrom(SPLASH_TIMELINE.lineDraw[0]);
  }

  private render(t: number, withField: boolean): void {
    const T = SPLASH_TIMELINE;
    if (!this.fieldFading) {
      const a = withField ? seg(T.fieldIn, t) * (1 - seg(T.fieldOut, t)) : 0;
      this.els.field.style.opacity = String(a);
      this.els.field.style.visibility = a > SPLASH_VISIBLE_EPSILON ? "visible" : "hidden";
    }
    this.painter.render(t, this.getInk());
    this.els.cells.forEach((el, i) => {
      const level = cellLevel(SPLASH_CELLS[i], t);
      if (level === this.levels[i]) return;
      this.levels[i] = level;
      el.style.opacity = String(level / SPLASH_FILL_LEVELS);
    });
  }

  private setPhase(phase: SplashPhase): void {
    this.els.root.dataset.splashPhase = phase;
  }

  private setField(state: SplashFieldState): void {
    this.els.root.dataset.splashField = state;
  }

  private later(fn: () => void, ms: number): void {
    this.timers.push(setTimeout(fn, ms));
  }
}

function box(el: HTMLElement, r: SplashRect): void {
  el.style.left = `${r.x}px`;
  el.style.top = `${r.y}px`;
  el.style.width = `${r.w}px`;
  el.style.height = `${r.h}px`;
}
