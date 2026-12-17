import {
  useEffect,
  useLayoutEffect,
  useState,
  type MutableRefObject,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, Loader2 } from "../../../shared/ui/icons";
import { useZoomPan } from "../zoom-pan/useZoomPan";
import { ZoomPanCanvas } from "../zoom-pan/ZoomPanCanvas";
import { ZoomPanToolbar } from "../zoom-pan/ZoomPanToolbar";
import { VIEWPORT_EDGE_GUTTER, VIEWPORT_PADDING, type Size } from "../zoom-pan/zoomPanMath";
import { MEDIA_I18N_NS, MEDIA_NAV_FADE_MS } from "./mediaViewerConstants";
import {
  mediaNavGeometry,
  mediaNavSideAt,
  mediaToolbarLiftPx,
  type MediaNavGeometry,
  type MediaNavSide,
} from "./mediaViewerLayout";
import type { MediaItem } from "./mediaViewerTypes";
import type { BackdropDismissHandlers } from "./useBackdropDismiss";
import { useHoverNone } from "./useHoverNone";
import type { MediaSourceState } from "./useMediaSource";

const NAV_CLASS =
  "absolute top-1/2 z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-scrim-soft text-on-scrim transition-[opacity,background-color] hover:bg-on-scrim/20 hover:opacity-100 disabled:cursor-not-allowed disabled:opacity-30";
/**
 * 箭头两种显示：常驻低调半透明（始终可见可点，不靠悬停才出现——实测里用户找不到只在热区淡入的箭头），
 * 指针进入该侧热区时加强。
 */
const NAV_VISIBILITY_CLASS = {
  resident: "opacity-60",
  shown: "opacity-100",
} as const;
type NavVisibility = keyof typeof NAV_VISIBILITY_CLASS;
const NAV_ICON_SIZE = 22;
const LOADER_SIZE = 28;
const FRAME_GUTTERS = 2;

/** 两个箭头的 left（相对画布 frame 左缘）。 */
export type MediaNavLeft = Pick<MediaNavGeometry, "prevLeft" | "nextLeft">;

export interface MediaImageStageProps {
  item: MediaItem;
  source: MediaSourceState;
  /** 查看器的 Ctrl/⌘ + 0 经此调用当前画布的「适应窗口」。 */
  fitRef: MutableRefObject<(() => void) | null>;
  index: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  /** 画布里图片四周的留白也算遮罩：点击关闭查看器。 */
  backdropHandlers: BackdropDismissHandlers;
  /** 缩放 / 旋转组渲染进外层工具栏的这个容器；为空时不渲染。 */
  toolbarSlot: HTMLElement | null;
  /** 图片解码出原图尺寸后回报（文件名行显示）。 */
  onNaturalSize: (size: Size) => void;
  /** 工具栏该上移多少像素才能贴着图片下缘（见 `mediaToolbarLiftPx`）；缩放、旋转、窗口变化后重报。 */
  onToolbarLift?: (lift: number) => void;
  /**
   * 箭头位置只由舞台宽度决定（`mediaNavGeometry`）；舞台量到尺寸且图片已解码时回报。
   * 查看器记下来，切图后画布重新挂载、还没量到舞台前沿用，箭头不动也不闪。
   */
  onNavLeft?: (left: MediaNavLeft) => void;
  /** 上一次回报的箭头位置；为空（第一次打开）且尺寸未知时箭头先不可见，量到后直接出现在固定位置。 */
  lastNavLeft?: MediaNavLeft | null;
}

interface NavButtonProps {
  side: MediaNavSide;
  left: number | null;
  visibility: NavVisibility;
  disabled: boolean;
  label: string;
  onClick: () => void;
}

function NavButton({ side, left, visibility, disabled, label, onClick }: NavButtonProps) {
  const Icon = side === "prev" ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      className={`${NAV_CLASS} ${NAV_VISIBILITY_CLASS[visibility]}${left === null ? " invisible" : ""}`}
      style={{ left: left ?? undefined, transitionDuration: `${MEDIA_NAV_FADE_MS}ms` }}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      data-nav-side={side}
      data-visibility={visibility}
    >
      <Icon size={NAV_ICON_SIZE} />
    </button>
  );
}

interface NavPairProps {
  navLeft: MediaNavLeft | null;
  visibility: (side: MediaNavSide) => NavVisibility;
  index: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
}

/** 左右两个箭头；位置未知（`navLeft` 为空）时不可见，不按没量好的舞台宽度乱放。 */
function NavPair({ navLeft, visibility, index, total, onPrev, onNext }: NavPairProps) {
  const { t } = useTranslation(MEDIA_I18N_NS);
  return (
    <>
      <NavButton
        side="prev"
        left={navLeft?.prevLeft ?? null}
        visibility={visibility("prev")}
        disabled={index <= 0}
        label={t("mediaViewer.prev")}
        onClick={onPrev}
      />
      <NavButton
        side="next"
        left={navLeft?.nextLeft ?? null}
        visibility={visibility("next")}
        disabled={index >= total - 1}
        label={t("mediaViewer.next")}
        onClick={onNext}
      />
    </>
  );
}

/**
 * 已加载的图片画布：按当前张重新挂载（key），保证 frame 尺寸测量与缩放状态从头开始。
 * 左右箭头固定在舞台左右两侧，与图片尺寸、缩放和平移都无关；
 * 显隐由舞台上的 pointermove 按坐标判断，不加透明覆盖层，热区里点到留白照样关闭。
 */
function ReadyImage({
  item,
  src,
  fitRef,
  index,
  total,
  onPrev,
  onNext,
  backdropHandlers,
  toolbarSlot,
  onNaturalSize,
  onToolbarLift,
  onNavLeft,
  lastNavLeft = null,
}: Omit<MediaImageStageProps, "source"> & { src: string }) {
  const { t } = useTranslation(MEDIA_I18N_NS);
  const view = useZoomPan(src);
  const { fitToWindow, naturalSize, viewportSize, fittedSize } = view;
  // 触屏等没有悬停的设备无从「加强」，箭头直接全不透明。
  const hoverNone = useHoverNone();
  const [hoverSide, setHoverSide] = useState<MediaNavSide | null>(null);
  useLayoutEffect(() => {
    fitRef.current = fitToWindow;
    return () => {
      if (fitRef.current === fitToWindow) fitRef.current = null;
    };
  }, [fitRef, fitToWindow]);
  useEffect(() => {
    if (naturalSize.width && naturalSize.height) onNaturalSize(naturalSize);
  }, [naturalSize, onNaturalSize]);
  // 尺寸未知时不报：查看器保留上一张的位置，切图时工具栏不先掉到底再弹回来。
  // 画布内容（图片 + 四周留白）超过舞台高度时会出现纵向滚动，图片按占满舞台算。
  const stageHeight = viewportSize.height ? viewportSize.height + VIEWPORT_EDGE_GUTTER * 2 : 0;
  const imageHeight = fittedSize
    ? fittedSize.boundsHeight + VIEWPORT_PADDING > stageHeight
      ? stageHeight
      : fittedSize.boundsHeight
    : null;
  useLayoutEffect(() => {
    if (stageHeight > 0 && imageHeight !== null) {
      onToolbarLift?.(mediaToolbarLiftPx(stageHeight, imageHeight));
    }
  }, [stageHeight, imageHeight, onToolbarLift]);

  const multiple = total > 1;
  const frameWidth = viewportSize.width + VIEWPORT_EDGE_GUTTER * FRAME_GUTTERS;
  // 重新挂载后舞台还没量到时 frameWidth 接近 0，算出的右箭头会闪到左侧；这时沿用上一张回报的位置。
  // 第一次打开时等图片解码后再显示，箭头与图片同时出现。
  const measured = viewportSize.width > 0 && fittedSize !== null;
  const { prevLeft, nextLeft } = mediaNavGeometry(frameWidth);
  const navLeft = measured ? { prevLeft, nextLeft } : lastNavLeft;
  useLayoutEffect(() => {
    if (measured) onNavLeft?.({ prevLeft, nextLeft });
  }, [measured, prevLeft, nextLeft, onNavLeft]);
  const visibility = (side: MediaNavSide): NavVisibility =>
    hoverNone || hoverSide === side ? "shown" : "resident";
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    // 工具组经 portal 渲染在工具栏里，它的指针事件也会沿组件树冒到这里；不算在舞台上。
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) {
      setHoverSide(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const hit = mediaNavGeometry(rect.width);
    setHoverSide(mediaNavSideAt(hit, event.clientX - rect.left));
  };

  return (
    <div
      className="relative h-full w-full"
      data-testid="media-viewer-image-area"
      onPointerMove={multiple ? onPointerMove : undefined}
      onPointerLeave={multiple ? () => setHoverSide(null) : undefined}
    >
      <ZoomPanCanvas
        view={view}
        src={src}
        name={item.name}
        frameClassName=""
        testId="media-viewer-image"
        backdropHandlers={backdropHandlers}
      >
        {multiple && (
          <NavPair
            navLeft={navLeft}
            visibility={visibility}
            index={index}
            total={total}
            onPrev={onPrev}
            onNext={onNext}
          />
        )}
      </ZoomPanCanvas>
      {toolbarSlot &&
        createPortal(
          <ZoomPanToolbar view={view} fitLabel={t("mediaViewer.fit")} placement="inline" />,
          toolbarSlot,
        )}
    </div>
  );
}

/** 图片尚未就绪时的占位：加载中转圈，失败给文案。查看态与编辑态共用。 */
export function MediaStagePlaceholder({ failed }: { failed: boolean }) {
  const { t } = useTranslation("editor");
  return failed ? (
    <span className="text-body text-on-scrim/70">{t("file.loadFailed")}</span>
  ) : (
    <Loader2 size={LOADER_SIZE} className="animate-spin text-on-scrim/80" />
  );
}

/** 图片舞台：可缩放画布 + 固定在舞台两侧的左右切换箭头（首尾置灰，不循环）。 */
export function MediaImageStage({ source, ...props }: MediaImageStageProps) {
  if (source.status === "ready") {
    return <ReadyImage key={props.item.sourceKey} src={source.src} {...props} />;
  }
  const placeholder = <MediaStagePlaceholder failed={source.status === "failed"} />;
  if (props.total <= 1 || !props.lastNavLeft) return placeholder;
  // 加载中 / 失败时箭头留在上一张的位置照常可点（连续切图不被打断）；
  // 外层与画布 frame 同为舞台内容区大小，left 的参照系一致。
  return (
    <div
      className="relative flex h-full w-full items-center justify-center"
      {...props.backdropHandlers}
    >
      {placeholder}
      <NavPair
        navLeft={props.lastNavLeft}
        visibility={() => "resident"}
        index={props.index}
        total={props.total}
        onPrev={props.onPrev}
        onNext={props.onNext}
      />
    </div>
  );
}
