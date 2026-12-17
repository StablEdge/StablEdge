import { useEffect, type RefObject } from "react";
import { clamp, readIntroColors, type IntroColors } from "./pageIntroMotion";

/** 外壳和场景共用的一点可变状态：何时开始收尾、鼠标在哪。改它不触发 React 渲染。 */
export interface IntroClock {
  leaveAt: number | null;
  mouse: { x: number; y: number } | null;
  /** 收尾走完：外壳据此卸载开场。 */
  onLeft: () => void;
}

/** 收尾的最后这一段把整层（含底色）淡出，露出下面的真实页面。 */
const SHELL_FADE_FROM = 0.6;

export interface SceneCtx<D> {
  /** 场景自己的 DOM 层：mount 时清空，场景往里加元素，每帧只改 style。 */
  html: HTMLDivElement;
  /** jsdom 等拿不到 2d 上下文时为 null，场景跳过画布部分。 */
  g: CanvasRenderingContext2D | null;
  W: number;
  H: number;
  /** 从开场起算的毫秒；减少动态效果时固定为 settle（静止的终态）。 */
  t: number;
  dt: number;
  /** 收尾进度 0 → 1。 */
  leave: number;
  animated: boolean;
  mouse: { x: number; y: number } | null;
  col: IntroColors;
  data: D;
}

/**
 * 一段开场画面：mount 搭元素并返回场景私有数据，frame 按 ctx.t / ctx.leave 画一帧。
 * 球体、光束用 Canvas 2D，卡片和列表用 DOM + transform，每帧都不经过 React。
 */
export interface IntroScene<D> {
  /** 收尾动画时长（毫秒）。 */
  leaveMs: number;
  /** 文案浮出的时刻（毫秒）。 */
  ctaAt: number;
  /** 减少动态效果时画这一刻的静止画面。 */
  settle: number;
  mount: (ctx: SceneCtx<D>) => D;
  /**
   * 舞台尺寸变化后按新的 ctx.W / ctx.H 重排：保留已有 DOM 和动画状态，只改位置和尺寸。
   * 没实现的场景退回 mount 重建（重建后会立刻同步画一帧，不留没写 transform 的帧）。
   */
  relayout?: (ctx: SceneCtx<D>) => void;
  frame: (ctx: SceneCtx<D>) => void;
}

/** 背景极光缓慢漂移的周期。 */
const AURA_PERIOD_MS = 16000;
/** 第一帧没有上一帧可比时按一帧算。 */
const FIRST_FRAME_DT_MS = 16;
/** 单帧步长上限：切后台回来或卡顿后不让动画一下跳太远。 */
const MAX_FRAME_DT_MS = 100;

export interface SceneRefs {
  stage: RefObject<HTMLDivElement | null>;
  canvas: RefObject<HTMLCanvasElement | null>;
  html: RefObject<HTMLDivElement | null>;
  aura: RefObject<HTMLDivElement | null>;
}

export function useSceneLoop<D>(
  refs: SceneRefs,
  scene: IntroScene<D>,
  clock: RefObject<IntroClock>,
  animated: boolean,
): void {
  useEffect(() => {
    const stage = refs.stage.current;
    const cv = refs.canvas.current;
    const html = refs.html.current;
    if (!stage || !cv || !html) return;
    const g = (typeof cv.getContext === "function" ? cv.getContext("2d") : null) ?? null;
    const ctx: SceneCtx<D> = {
      html,
      g,
      W: 0,
      H: 0,
      t: 0,
      dt: FIRST_FRAME_DT_MS,
      leave: 0,
      animated,
      mouse: null,
      col: readIntroColors(),
      data: undefined as D,
    };
    let start: number | null = null;
    let last: number | null = null;
    let raf = 0;
    let dead = false;

    /** 按舞台当前尺寸更新 W/H 和画布像素尺寸（改 canvas.width 会清空画布并重置变换）。 */
    const fitCanvas = (W: number, H: number) => {
      ctx.W = W;
      ctx.H = H;
      const dpr = window.devicePixelRatio || 1;
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
      cv.style.width = `${W}px`;
      cv.style.height = `${H}px`;
      g?.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const mount = () => {
      fitCanvas(stage.clientWidth, stage.clientHeight);
      html.textContent = "";
      ctx.data = scene.mount(ctx);
    };

    const draw = (stamp: number) => {
      // 缩放时会用 performance.now() 插画一帧，随后 rAF 给的帧时间戳可能略早于它：时间只进不退。
      const now = last === null ? stamp : Math.max(stamp, last);
      start ??= now;
      ctx.dt = last === null ? FIRST_FRAME_DT_MS : Math.min(MAX_FRAME_DT_MS, now - last);
      last = now;
      ctx.t = animated ? now - start : scene.settle;
      const leaveAt = clock.current?.leaveAt ?? null;
      ctx.leave = leaveAt === null ? 0 : clamp((performance.now() - leaveAt) / scene.leaveMs);
      ctx.mouse = clock.current?.mouse ?? null;
      const aura = refs.aura.current;
      if (aura && animated) {
        const k = 0.5 - 0.5 * Math.cos((Math.PI * ctx.t) / AURA_PERIOD_MS);
        aura.style.transform = `translate(${(4 * k).toFixed(2)}%,${(-3 * k).toFixed(2)}%) scale(${(1 + 0.08 * k).toFixed(3)})`;
      }
      scene.frame(ctx);
      if (ctx.leave > 0) {
        stage.style.opacity = String(
          1 - clamp((ctx.leave - SHELL_FADE_FROM) / (1 - SHELL_FADE_FROM)),
        );
      }
    };

    const tick = (now: number) => {
      if (dead) return;
      draw(now);
      if (ctx.leave >= 1) {
        dead = true;
        clock.current?.onLeft();
        return;
      }
      if (animated) raf = requestAnimationFrame(tick);
    };

    // 首次照常搭（即使此刻还没排版、尺寸是 0）：拿到真实尺寸后由下面的 resize 回调重排。
    mount();
    raf = requestAnimationFrame(tick);

    /**
     * ResizeObserver 回调排在本帧 rAF 之后、绘制之前，所以这里必须同步画完一帧：
     * 之前只重建 DOM、等下一个 rAF 再写 transform，窗口连续缩放时每一帧绘制出来的都是
     * 刚建好、还停在 (0,0) 的节点，画布也刚被 canvas.width 清空。
     * 浏览器每次渲染更新最多投递一次回调，天然是一帧一次，不用另做节流。
     */
    const onStageResize = () => {
      if (dead) return;
      const W = stage.clientWidth;
      const H = stage.clientHeight;
      // 舞台被隐藏或折叠成 0 时不 mount 也不重排，保留上一版布局，等有了真实尺寸再排。
      if (W === 0 || H === 0) return;
      if (W === ctx.W && H === ctx.H) return;
      if (scene.relayout) {
        fitCanvas(W, H);
        scene.relayout(ctx);
      } else {
        mount();
      }
      draw(performance.now());
    };

    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onStageResize);
    resize?.observe(stage);

    // 开场中切换明暗：重新取色；静止画面要重画一帧。
    const theme =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            ctx.col = readIntroColors();
            if (!animated && !dead) draw(performance.now());
          });
    theme?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });

    return () => {
      dead = true;
      cancelAnimationFrame(raf);
      resize?.disconnect();
      theme?.disconnect();
      html.textContent = "";
    };
  }, [refs, scene, clock, animated]);
}
