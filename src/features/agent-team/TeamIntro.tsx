import { memo, useEffect, useId, useMemo, useRef, useState, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { RoleFace } from "./RoleFace";
import { ROLE_EYES, ROLE_MOUTHS, randomAppearance, type RoleAppearance } from "./roleAppearance";
import { FIGURE_SIZE } from "./officeSceneLayout";
import { prefersReducedMotion } from "./roleMood";
import { useStudioTheme } from "./studioTheme";
import {
  INTRO_TIMING,
  introGrid,
  introLens,
  popDelay,
  springIn,
  type IntroGrid,
} from "./teamIntroLayout";

/** 拖动松手后的惯性衰减、回中速度；收拢时整片缩到多小。 */
const PAN_FRICTION = 0.9;
const PAN_RETURN = 0.96;
const LEAVE_SHRINK = 0.55;
/** 标题背后压暗的椭圆半径（像素），固定大小，不随画面放大罩住整片蜂窝。 */
const VEIL = { rx: 420, ry: 190 };

type FaceFrame = { x: number; y: number; size: number; line: number };

interface FaceSlot {
  look: RoleAppearance;
  /** 换过几次表情；变了就压扁弹一下。 */
  beat: number;
}

const pick = <T,>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)];

const newSlot = (): FaceSlot => ({ look: randomAppearance(), beat: 0 });

const IntroFace = memo(function IntroFace({
  slot,
  frame,
  animated,
}: {
  slot: FaceSlot;
  frame: FaceFrame;
  animated: boolean;
}) {
  const squash = useRef<SVGAnimateTransformElement>(null);
  useEffect(() => {
    const element = squash.current;
    if (slot.beat > 0 && element && typeof element.beginElement === "function") {
      element.beginElement();
    }
  }, [slot.beat]);
  return (
    <g>
      {animated && (
        <animateTransform
          ref={squash}
          attributeName="transform"
          type="scale"
          values="1.12 0.82;1 1"
          dur="0.32s"
          begin="indefinite"
        />
      )}
      <RoleFace appearance={slot.look} outlined frame={frame} />
    </g>
  );
});

/**
 * 团队页首次进入的开场：整片蜂窝从放大 + 模糊缩回，角色从中心一圈圈弹出、不停换表情，
 * 随后中间压暗、浮出「开始体验团队功能」。点按钮后角色往中心收拢消失，再交给页面。
 * 系统开了减少动态效果时直接显示静止的蜂窝和按钮。
 */
export function TeamIntro({ onStart }: { onStart: () => void }) {
  const { t } = useTranslation("pages");
  const ids = useId();
  const blurId = `${ids}-blur`;
  const veilId = `${ids}-veil`;
  const [animated] = useState(() => !prefersReducedMotion());
  const [size, setSize] = useState({ width: 0, height: 0 });
  const grid = useMemo(() => introGrid(size.width, size.height), [size]);
  const gridRef = useRef<IntroGrid>(grid);
  gridRef.current = grid;
  const { office } = useStudioTheme();
  // 黑线按办公室工位角色的比例跟着角色放大，大屏上不会显得细。
  const frame = useMemo<FaceFrame>(
    () => ({
      x: -grid.faceSize / 2,
      y: -grid.faceSize / 2,
      size: grid.faceSize,
      line: (grid.faceSize * office.outlineWidth) / FIGURE_SIZE.seat,
    }),
    [grid.faceSize, office.outlineWidth],
  );
  const [slots, setSlots] = useState<FaceSlot[]>(() => grid.cells.map(newSlot));
  const [ctaShown, setCtaShown] = useState(!animated);
  const [leaving, setLeaving] = useState(false);
  const stageRef = useRef<HTMLDivElement>(null);
  const hiveRef = useRef<SVGGElement>(null);
  const blurRef = useRef<SVGFEGaussianBlurElement>(null);
  /** 按格子序号存；画面变大多出的格子先透明，等下一帧摆好位置。 */
  const cellRefs = useRef<(SVGGElement | null)[]>([]);
  const pan = useRef({ x: 0, y: 0, vx: 0, vy: 0 });
  const drag = useRef<{ x: number; y: number } | null>(null);
  const leaveAt = useRef<number | null>(null);
  const onStartRef = useRef(onStart);
  onStartRef.current = onStart;

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () =>
      setSize((previous) =>
        previous.width === stage.clientWidth && previous.height === stage.clientHeight
          ? previous
          : { width: stage.clientWidth, height: stage.clientHeight },
      );
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const missing = grid.cells.length - slots.length;
    if (missing > 0) {
      setSlots((previous) => [...previous, ...Array.from({ length: missing }, newSlot)]);
    }
  }, [grid.cells.length, slots.length]);

  useEffect(() => {
    if (!animated) return;
    const timer = setInterval(() => {
      setSlots((previous) => {
        const next = [...previous];
        for (let i = 0; i < INTRO_TIMING.swapCount; i++) {
          const index = Math.floor(Math.random() * next.length);
          const slot = next[index];
          next[index] = {
            look: { ...slot.look, eyes: pick(ROLE_EYES), mouth: pick(ROLE_MOUTHS) },
            beat: slot.beat + 1,
          };
        }
        return next;
      });
    }, INTRO_TIMING.swapEvery);
    return () => clearInterval(timer);
  }, [animated]);

  useEffect(() => {
    const hive = hiveRef.current;
    if (animated) hive?.setAttribute("filter", `url(#${blurId})`);
    let frame = 0;
    let startedAt: number | null = null;
    let ctaDone = !animated;
    const tick = (now: number) => {
      startedAt ??= now;
      const elapsed = now - startedAt;
      const width = stageRef.current?.clientWidth ?? 0;
      const height = stageRef.current?.clientHeight ?? 0;
      const offset = pan.current;
      if (!drag.current) {
        offset.x = (offset.x + offset.vx) * PAN_RETURN;
        offset.y = (offset.y + offset.vy) * PAN_RETURN;
        offset.vx *= PAN_FRICTION;
        offset.vy *= PAN_FRICTION;
      }
      const leave =
        leaveAt.current === null ? 0 : Math.min((now - leaveAt.current) / INTRO_TIMING.leaveMs, 1);
      const pull = 1 - leave * leave;
      const zoom = animated
        ? 1 + (INTRO_TIMING.zoomFrom - 1) * Math.exp(-elapsed / INTRO_TIMING.zoomTau)
        : 1;
      hive?.setAttribute(
        "transform",
        `translate(${width / 2} ${height / 2}) scale(${zoom * (1 - LEAVE_SHRINK * leave * leave)})`,
      );
      hive?.setAttribute("opacity", String(1 - leave));
      const blur = animated ? INTRO_TIMING.blurFrom * (1 - elapsed / INTRO_TIMING.blurMs) : 0;
      if (blur > 0) blurRef.current?.setAttribute("stdDeviation", blur.toFixed(1));
      else hive?.removeAttribute("filter");

      const current = gridRef.current;
      current.cells.forEach((cell, index) => {
        const element = cellRefs.current[index];
        if (!element) return;
        const grow = animated
          ? springIn((elapsed - popDelay(cell, current)) / INTRO_TIMING.popMs)
          : 1;
        const lens = introLens(cell.x + offset.x, cell.y + offset.y, width, height);
        element.setAttribute(
          "transform",
          `translate(${(lens.x * pull).toFixed(1)} ${(lens.y * pull).toFixed(1)}) scale(${(lens.scale * grow).toFixed(3)})`,
        );
        element.setAttribute("opacity", grow <= 0 ? "0" : String(Math.min(1, lens.scale * 1.6)));
      });

      if (!ctaDone && elapsed >= INTRO_TIMING.ctaAt) {
        ctaDone = true;
        setCtaShown(true);
      }
      if (leave >= 1) {
        onStartRef.current();
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [animated, blurId]);

  const start = () => {
    if (!animated) {
      onStart();
      return;
    }
    leaveAt.current = performance.now();
    setLeaving(true);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if ((event.target as Element).closest("button")) return;
    drag.current = { x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const last = drag.current;
    if (!last) return;
    const dx = event.clientX - last.x;
    const dy = event.clientY - last.y;
    pan.current = { x: pan.current.x + dx, y: pan.current.y + dy, vx: dx, vy: dy };
    drag.current = { x: event.clientX, y: event.clientY };
  };
  const endDrag = () => {
    drag.current = null;
  };

  const ctaVisible = ctaShown && !leaving;
  return (
    <div
      ref={stageRef}
      className="relative min-h-0 flex-1 cursor-grab touch-none select-none overflow-hidden bg-surface text-surface active:cursor-grabbing"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <svg className="absolute inset-0 h-full w-full" aria-hidden>
        <defs>
          <filter id={blurId} x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur ref={blurRef} stdDeviation="0" />
          </filter>
          <radialGradient id={veilId}>
            <stop offset="45%" stopColor="currentColor" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </radialGradient>
        </defs>
        <g ref={hiveRef}>
          {grid.cells.map((_, index) => {
            const slot = slots[index];
            return (
              slot && (
                <g
                  key={index}
                  ref={(element) => {
                    cellRefs.current[index] = element;
                  }}
                  opacity={0}
                >
                  <IntroFace slot={slot} frame={frame} animated={animated} />
                </g>
              )
            );
          })}
        </g>
        <svg
          x="50%"
          y="50%"
          overflow="visible"
          className={`transition-opacity duration-500 ${ctaVisible ? "opacity-95" : "opacity-0"}`}
        >
          <ellipse rx={VEIL.rx} ry={VEIL.ry} fill={`url(#${veilId})`} />
        </svg>
      </svg>
      <div
        className={`pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center transition duration-500 ${
          ctaVisible ? "translate-y-0 opacity-100" : "translate-y-4 opacity-0"
        }`}
      >
        <h3 className="text-title font-semibold text-fg">{t("agentTeam.intro.title")}</h3>
        <p className="mt-2 text-body text-fg-muted">{t("agentTeam.intro.subtitle")}</p>
        <button
          type="button"
          disabled={!ctaVisible}
          onClick={start}
          className="pointer-events-auto mt-6 rounded-full bg-brand-500 px-7 py-3 text-subtitle font-semibold text-on-accent shadow-lg transition hover:scale-105 hover:bg-brand-600 active:scale-95"
        >
          {t("agentTeam.intro.start")}
        </button>
      </div>
    </div>
  );
}
