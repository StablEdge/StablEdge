/**
 * 测试用：把 `useZoomPan` + 画布 + 浮条拼起来，并在 jsdom 里给画布量出尺寸
 * （jsdom 不做布局，frame / 原图尺寸都要手工指定）。
 */
import { act, fireEvent, screen } from "@testing-library/react";
import type { MouseEvent } from "react";
import { useZoomPan } from "../useZoomPan";
import { ZoomPanCanvas } from "../ZoomPanCanvas";
import { ZoomPanToolbar } from "../ZoomPanToolbar";

export const CANVAS_TEST_ID = "zoom-pan-canvas";
export const OUTER_TEST_ID = "zoom-pan-outer";
/** frame 412×312 扣掉两侧 6px 后视口 400×300；1000×800 的图适应后 335×268，100% 时不超出视口。 */
export const FRAME_SIZE = { width: 412, height: 312 };
export const NATURAL_SIZE = { width: 1000, height: 800 };
/** 模拟图片在视口内容层里的起点（client 坐标）。 */
export const IMAGE_ORIGIN = 10;

export interface HarnessProps {
  resetKey?: string;
  onBackdropClick?: (event: MouseEvent<HTMLDivElement>) => void;
}

export function ZoomPanHarness({ resetKey = "a", onBackdropClick }: HarnessProps) {
  const view = useZoomPan(resetKey);
  return (
    <div data-testid={OUTER_TEST_ID}>
      <ZoomPanCanvas
        view={view}
        src={`blob:${resetKey}`}
        name="pic.png"
        frameClassName="p-1.5"
        testId={CANVAS_TEST_ID}
        backdropHandlers={onBackdropClick ? { onClick: onBackdropClick } : undefined}
      >
        <ZoomPanToolbar view={view} />
      </ZoomPanCanvas>
    </div>
  );
}

export function canvasViewport(): HTMLElement {
  return screen.getByTestId(CANVAS_TEST_ID);
}

export function canvasFrame(): HTMLElement {
  const frame = canvasViewport().parentElement;
  if (!frame) throw new Error("zoom-pan frame missing");
  return frame;
}

export function canvasImage(): HTMLImageElement {
  const image = canvasViewport().querySelector("img");
  if (!image) throw new Error("zoom-pan image missing");
  return image;
}

/** 图片四周留白层（查看器里点它关闭）。 */
export function canvasPadding(): HTMLElement {
  const padding = canvasViewport().firstElementChild;
  if (!(padding instanceof HTMLElement)) throw new Error("zoom-pan padding missing");
  return padding;
}

function defineSize(element: Element, width: string, height: string, size: typeof FRAME_SIZE) {
  Object.defineProperty(element, width, { configurable: true, value: size.width });
  Object.defineProperty(element, height, { configurable: true, value: size.height });
}

/** 只量出 frame 尺寸（不触发图片 load）。 */
export function sizeFrame(): void {
  defineSize(canvasFrame(), "clientWidth", "clientHeight", FRAME_SIZE);
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

/**
 * 量出 frame 与原图尺寸，并让图片的包围盒跟着当前样式宽高与视口滚动走，
 * 这样缩放后的锚点校正在 jsdom 里也能验证。
 */
export function layoutCanvas(): void {
  sizeFrame();
  const image = canvasImage();
  const viewport = canvasViewport();
  defineSize(image, "naturalWidth", "naturalHeight", NATURAL_SIZE);
  image.getBoundingClientRect = () => {
    const width = parseFloat(image.style.width) || 0;
    const height = parseFloat(image.style.height) || 0;
    const left = IMAGE_ORIGIN - viewport.scrollLeft;
    const top = IMAGE_ORIGIN - viewport.scrollTop;
    return {
      left,
      top,
      width,
      height,
      x: left,
      y: top,
      right: left + width,
      bottom: top + height,
      toJSON: () => ({}),
    };
  };
  fireEvent.load(image);
}

export function zoomLabel(): string | null {
  return canvasViewport().getAttribute("aria-label");
}
