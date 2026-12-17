import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useOverlayBrowserAvoidance } from "../../shared/ui/overlay/browserAvoidance";
import { USAGE_INTRO_TESTID, isCenteredIntroStep } from "./constants";
import { placeIntroCard, type IntroSize } from "./introCardPlacement";
import { useIntroStore } from "./introStore";
import { UsageIntroStepCard, UsageIntroWelcomeCard } from "./UsageIntroCards";
import { useSpotlightRects, type SpotlightRect } from "./useSpotlightRect";
import { useIntroTourSteps } from "./useUsageIntroSteps";

/** 非高亮区遮罩不透明度（0–1）。 */
const OVERLAY_DIM_OPACITY = 0.78;
/** 非高亮区背景模糊（px）。 */
const OVERLAY_BLUR_PX = 32;
/** 高亮选区圆角（px）。 */
const SPOTLIGHT_RADIUS_PX = 12;
/** 步骤卡片宽度（px）；快捷键步骤内容更宽。 */
const STEP_CARD_WIDTH_PX = 352;
const SHORTCUTS_CARD_WIDTH_PX = 416;
/** 首次测量前用来定位的卡片高度估计（px）。 */
const STEP_CARD_ESTIMATED_HEIGHT_PX = 240;

/** 生成一个圆角矩形的 SVG path（用于在遮罩上挖洞）。 */
function roundedRectPath(rect: SpotlightRect, radius: number): string {
  const r = Math.max(0, Math.min(radius, rect.width / 2, rect.height / 2));
  const left = rect.left;
  const top = rect.top;
  const right = rect.left + rect.width;
  const bottom = rect.top + rect.height;
  return [
    `M ${left + r} ${top}`,
    `H ${right - r}`,
    `A ${r} ${r} 0 0 1 ${right} ${top + r}`,
    `V ${bottom - r}`,
    `A ${r} ${r} 0 0 1 ${right - r} ${bottom}`,
    `H ${left + r}`,
    `A ${r} ${r} 0 0 1 ${left} ${bottom - r}`,
    `V ${top + r}`,
    `A ${r} ${r} 0 0 1 ${left + r} ${top}`,
    "Z",
  ].join(" ");
}

function spotlightMaskStyle(rects: SpotlightRect[]): CSSProperties {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // 用 evenodd：外层整屏 + 内层圆角矩形，重叠区域相消 => 高亮区变为透明的“洞”。
  // 注意：mask-image 按 alpha 通道判定，必须真正挖洞而非填黑。
  // 多个洞（栏 + 打开它的入口）互不重叠，evenodd 下各自透明。
  const outer = `M0 0 H${vw} V${vh} H0 Z`;
  const hole = rects.map((rect) => roundedRectPath(rect, SPOTLIGHT_RADIUS_PX)).join(" ");
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' width='${vw}' height='${vh}'>` +
    `<path fill='white' fill-rule='evenodd' d='${outer} ${hole}'/></svg>`;
  const uri = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  return {
    WebkitMaskImage: uri,
    maskImage: uri,
    WebkitMaskSize: "100% 100%",
    maskSize: "100% 100%",
    WebkitMaskRepeat: "no-repeat",
    maskRepeat: "no-repeat",
  };
}

/** 高亮引导入口时外扩的留白（px）：按钮很小，贴边挖洞不显眼。 */
const ENTRY_SPOTLIGHT_PAD_PX = 4;

function padRect(rect: SpotlightRect, pad: number): SpotlightRect {
  return {
    top: rect.top - pad,
    left: rect.left - pad,
    width: rect.width + pad * 2,
    height: rect.height + pad * 2,
  };
}

function SpotlightLayers({
  rect,
  entry,
}: {
  rect: SpotlightRect | null;
  entry: SpotlightRect | null;
}) {
  const holes = [rect, entry].filter((r): r is SpotlightRect => r !== null);
  const dimStyle: CSSProperties = {
    backgroundColor: `rgba(0, 0, 0, ${OVERLAY_DIM_OPACITY})`,
    backdropFilter: `blur(${OVERLAY_BLUR_PX}px)`,
    WebkitBackdropFilter: `blur(${OVERLAY_BLUR_PX}px)`,
    ...(holes.length > 0 ? spotlightMaskStyle(holes) : {}),
  };

  return (
    <>
      <div className="fixed inset-0 pointer-events-auto" style={dimStyle} aria-hidden />
      {rect ? (
        <div
          className="fixed pointer-events-none rounded-xl ring-[1.5px] ring-inset ring-on-scrim/25 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08),0_0_24px_rgba(0,0,0,0.35)] transition-all duration-300 ease-out"
          style={{
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
            borderRadius: SPOTLIGHT_RADIUS_PX,
          }}
          aria-hidden
        />
      ) : null}
      {entry ? (
        // 入口用主色描边 + 呼吸光圈，告诉用户「点这里打开」。
        <div
          data-testid="usage-intro-entry-ring"
          className="fixed pointer-events-none animate-pulse ring-2 ring-brand-500 outline outline-4 outline-offset-2 outline-brand-500/30"
          style={{
            top: entry.top,
            left: entry.left,
            width: entry.width,
            height: entry.height,
            borderRadius: SPOTLIGHT_RADIUS_PX,
          }}
          aria-hidden
        />
      ) : null}
    </>
  );
}

/** 订阅卡片实际高度；宽度由步骤决定，不随内容变化。 */
function useCardHeight(deps: readonly unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(STEP_CARD_ESTIMATED_HEIGHT_PX);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setHeight(el.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { ref, height };
}

function useViewportSize(active: boolean): IntroSize {
  const [size, setSize] = useState<IntroSize>(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));

  useEffect(() => {
    if (!active) return undefined;
    const update = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [active]);

  return size;
}

/**
 * ← / → 切换，Enter 前进（焦点在按钮上时交给按钮自己），Esc 跳过或稍后再说。
 * 页面导览里 Esc 也走 `skip`，只关这一页（不写 skippedAllAt）。
 */
function useIntroKeyboard(active: boolean) {
  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const store = useIntroStore.getState();
      const onButton = event.target instanceof HTMLButtonElement;
      let handled = true;
      if (store.stage === "welcome") {
        if (event.key === "Enter" && !onButton) store.startTour();
        else if (event.key === "Escape") store.postpone();
        else handled = false;
      } else if (event.key === "ArrowRight" || (event.key === "Enter" && !onButton)) {
        store.nextStep();
      } else if (event.key === "ArrowLeft") {
        store.prevStep();
      } else if (event.key === "Escape") {
        store.skip();
      } else {
        handled = false;
      }
      if (!handled) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [active]);
}

/**
 * 首次登录功能介绍 overlay：欢迎卡 → 遮罩 + spotlight + 贴着高亮区的分步说明卡片。
 * 导览期间由 {@link UsageIntroDemoWorkspace} 展示骨架屏与占位预填充内容。
 */
export function UsageIntroOverlay() {
  const steps = useIntroTourSteps();
  const active = useIntroStore((s) => s.active);
  const pageTour = useIntroStore((s) => s.tour.kind === "page");
  const stage = useIntroStore((s) => s.stage);
  const stepIndex = useIntroStore((s) => s.stepIndex);
  const store = useIntroStore.getState();

  useOverlayBrowserAvoidance(active);
  useIntroKeyboard(active);

  const touring = active && stage === "tour";
  const step = steps[stepIndex];
  const centered = step ? isCenteredIntroStep(step.target) : false;
  const [rect = null, rawEntry = null] = useSpotlightRects(
    centered ? [] : [step?.target ?? "", step?.entryTarget ?? ""],
    touring,
  );
  const entry = rawEntry ? padRect(rawEntry, ENTRY_SPOTLIGHT_PAD_PX) : null;
  const viewport = useViewportSize(active);
  const { ref: cardRef, height: cardHeight } = useCardHeight([touring, stepIndex]);

  if (!active || !step) return null;

  const cardWidth = step.id === "shortcuts" ? SHORTCUTS_CARD_WIDTH_PX : STEP_CARD_WIDTH_PX;
  const position = placeIntroCard(
    centered ? null : rect,
    { width: cardWidth, height: cardHeight },
    viewport,
  );

  return createPortal(
    <div
      data-testid={USAGE_INTRO_TESTID.OVERLAY}
      className="fixed inset-0 z-[200] pointer-events-none"
      role="presentation"
    >
      <SpotlightLayers
        rect={touring && !centered ? rect : null}
        entry={touring && !centered ? entry : null}
      />
      {stage === "welcome" && !pageTour ? (
        <UsageIntroWelcomeCard
          stepCount={steps.length}
          onStart={store.startTour}
          onLater={store.postpone}
          onSkip={store.skipAll}
        />
      ) : (
        <UsageIntroStepCard
          ref={cardRef}
          steps={steps}
          stepIndex={stepIndex}
          style={{ top: position.top, left: position.left, width: cardWidth }}
          onPrev={store.prevStep}
          onNext={store.nextStep}
          onGoTo={store.goToStep}
          onSkip={store.skip}
          onComplete={store.complete}
          pageTour={pageTour}
        />
      )}
    </div>,
    document.body,
  );
}
