import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { useOverlayBrowserAvoidance } from "../../shared/ui/overlay/browserAvoidance";
import { INTRO_KICKER_CLASS, prefersReducedMotion } from "./pageIntroMotion";
import { useSceneLoop, type IntroClock, type IntroScene, type SceneRefs } from "./useSceneLoop";

export const PAGE_INTRO_TESTID = "page-intro";

/** 文案放在画面哪一侧，跟着各页构图走。 */
export type IntroCtaPos = "left" | "bottom" | "topLeft";

export interface IntroCopy {
  kicker?: string;
  /** 标题两行：第一行普通字；第二行是可选的普通前缀 + 主色渐变强调。 */
  titleLead?: string;
  titlePre?: string;
  titleEm?: string;
  subtitle: string;
  meta?: string;
  cta: string;
}

export interface PageIntroShellProps<D> {
  scene: IntroScene<D>;
  copy: IntroCopy;
  ctaPos: IntroCtaPos;
  /** 背景极光（CSS background），只用主色系。 */
  aura: string;
  /** 文案最大宽度，防止压到右侧的画面。 */
  ctaMaxWidth?: string;
  onDone: () => void;
}

const CTA_POS_STYLE: Record<IntroCtaPos, CSSProperties> = {
  left: { alignItems: "center", justifyContent: "flex-start", paddingLeft: "7%" },
  bottom: {
    alignItems: "flex-end",
    justifyContent: "center",
    paddingBottom: "9%",
    textAlign: "center",
  },
  topLeft: {
    alignItems: "flex-start",
    justifyContent: "flex-start",
    padding: "7% 0 0 7%",
  },
};

const CTA_HIDDEN_SHIFT: Record<IntroCtaPos, string> = {
  left: "translateX(-14px)",
  bottom: "translateY(12px)",
  topLeft: "translateY(-12px)",
};

const EM_STYLE: CSSProperties = {
  backgroundImage: "linear-gradient(100deg, var(--wna-primary) 10%, var(--brand-300) 90%)",
};

/**
 * 一级页首次进入开场的公共外壳：背景极光、画布层、场景 DOM 层、文案和按钮、跳过。
 * 点主按钮走完收尾动画再交还页面；点画面空白处、按 Esc、点「跳过」立即结束。
 * 系统开了减少动态效果时只画一帧静止终态，按钮直接可点、点了立即结束。
 */
export function PageIntroShell<D>({
  scene,
  copy,
  ctaPos,
  aura,
  ctaMaxWidth,
  onDone,
}: PageIntroShellProps<D>) {
  const { t } = useTranslation("pages");
  // 开场盖在整页上：挂着就让内置浏览器让位。
  useOverlayBrowserAvoidance(true);
  const [animated] = useState(() => !prefersReducedMotion());
  const [ctaShown, setCtaShown] = useState(!animated);
  const [leaving, setLeaving] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const html = useRef<HTMLDivElement>(null);
  const auraRef = useRef<HTMLDivElement>(null);
  const refs = useMemo<SceneRefs>(() => ({ stage, canvas, html, aura: auraRef }), []);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const finished = useRef(false);
  const finish = () => {
    if (finished.current) return;
    finished.current = true;
    doneRef.current();
  };
  const clock = useRef<IntroClock>({ leaveAt: null, mouse: null, onLeft: finish });
  clock.current.onLeft = finish;

  useSceneLoop(refs, scene, clock, animated);

  useEffect(() => {
    if (!animated) return;
    const timer = setTimeout(() => setCtaShown(true), scene.ctaAt);
    return () => clearTimeout(timer);
  }, [animated, scene.ctaAt]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      finish();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // finish 只读 ref，不需要随渲染重绑。
  }, []);

  const start = () => {
    if (!animated) {
      finish();
      return;
    }
    clock.current.leaveAt = performance.now();
    setLeaving(true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    clock.current.mouse = { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const ctaVisible = ctaShown && !leaving;
  const hasTitle = !!(copy.titleLead || copy.titleEm);
  return (
    <div
      ref={stage}
      data-testid={PAGE_INTRO_TESTID}
      role="dialog"
      aria-modal="false"
      aria-label={
        [copy.titleLead, copy.titlePre, copy.titleEm].filter(Boolean).join("") || copy.subtitle
      }
      className="absolute inset-0 z-30 select-none overflow-hidden bg-surface text-fg"
      style={{ containerType: "inline-size" }}
      onClick={(event) => {
        if (!(event.target as Element).closest("button")) finish();
      }}
      onPointerMove={onPointerMove}
      onPointerLeave={() => {
        clock.current.mouse = null;
      }}
    >
      <div
        ref={auraRef}
        aria-hidden
        className="pointer-events-none absolute"
        style={{ inset: "-25%", filter: "blur(70px)", opacity: 0.6, background: aura }}
      />
      <canvas ref={canvas} aria-hidden className="absolute inset-0" />
      <div ref={html} aria-hidden className="absolute inset-0" />
      <div
        className="pointer-events-none absolute inset-0 flex transition duration-700 ease-out"
        style={{
          ...CTA_POS_STYLE[ctaPos],
          opacity: ctaVisible ? 1 : 0,
          transform: ctaVisible ? "none" : CTA_HIDDEN_SHIFT[ctaPos],
        }}
      >
        <div style={{ maxWidth: ctaMaxWidth ?? (ctaPos === "left" ? "420px" : "560px") }}>
          {copy.kicker && (
            <IntroKicker text={copy.kicker} centered={ctaPos === "bottom"} className="mb-4" />
          )}
          {hasTitle && (
            <h3 className="m-0 text-title font-semibold tracking-tight text-fg">
              {copy.titleLead}
              {copy.titleLead && copy.titleEm && <br />}
              {copy.titlePre}
              {copy.titleEm && (
                <span className="bg-clip-text text-transparent" style={EM_STYLE}>
                  {copy.titleEm}
                </span>
              )}
            </h3>
          )}
          <p className={`${hasTitle ? "mt-3" : "mt-0"} text-body text-fg-muted`}>{copy.subtitle}</p>
          <div
            className={`mt-6 flex flex-wrap items-center gap-x-4 gap-y-3 ${
              ctaPos === "bottom" ? "justify-center" : ""
            }`}
          >
            <button
              type="button"
              disabled={!ctaVisible}
              onClick={start}
              className="group pointer-events-auto inline-flex h-10 flex-none items-center gap-2 whitespace-nowrap rounded-full bg-fg px-5 text-body font-semibold text-surface shadow-lg transition hover:-translate-y-px"
            >
              {copy.cta}
              <span aria-hidden className="transition-transform group-hover:translate-x-0.5">
                →
              </span>
            </button>
            {copy.meta && <span className="text-caption text-fg-subtle">{copy.meta}</span>}
          </div>
        </div>
      </div>
      <button
        type="button"
        onClick={finish}
        className="absolute right-4 top-3 rounded-full px-3 py-1 text-caption text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
      >
        {t("pageIntro.skip")}
      </button>
    </div>
  );
}

/** 标题上方的小号标签，前（居中时前后）各带一条短线。 */
export function IntroKicker({
  text,
  centered,
  className = "",
}: {
  text: string;
  centered?: boolean;
  className?: string;
}) {
  return (
    <div className={`${INTRO_KICKER_CLASS} ${className}`}>
      <span aria-hidden className="h-px w-5 bg-current" />
      {text}
      {centered && <span aria-hidden className="h-px w-5 bg-current" />}
    </div>
  );
}
