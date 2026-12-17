import { useEffect, useState, type RefObject } from "react";
import { MAX_FIT_SCALE } from "./annotatorConstants";
import { loadImageElement } from "./exportImage";
import type { Size } from "./shapes";

export type FittedImageStatus = "loading" | "ready" | "failed";

export interface FittedImage {
  status: FittedImageStatus;
  image: HTMLImageElement | null;
  naturalSize: Size | null;
  /** 显示比例：屏幕像素 / 原图像素。 */
  scale: number;
  displaySize: Size | null;
}

/** 等比缩放放进容器；小图不放大（上限 `MAX_FIT_SCALE`）。 */
export function fitScale(natural: Size, container: Size): number {
  if (natural.width <= 0 || natural.height <= 0) return 0;
  if (container.width <= 0 || container.height <= 0) return 0;
  return Math.min(
    MAX_FIT_SCALE,
    container.width / natural.width,
    container.height / natural.height,
  );
}

function useContainerSize(ref: RefObject<HTMLElement | null>): Size {
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/**
 * 加载图片并算出适配容器的显示比例。缩放 / 平移不在这里做：
 * 一期在抽 `useZoomPan`，接线时把它的倍率乘到 `scale` 上即可。
 */
export function useFittedImage(
  src: string,
  naturalSizeHint: Size | undefined,
  containerRef: RefObject<HTMLElement | null>,
): FittedImage {
  const container = useContainerSize(containerRef);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [status, setStatus] = useState<FittedImageStatus>("loading");

  useEffect(() => {
    let active = true;
    setStatus("loading");
    setImage(null);
    loadImageElement(src)
      .then((img) => {
        if (!active) return;
        setImage(img);
        setStatus("ready");
      })
      .catch(() => {
        if (active) setStatus("failed");
      });
    return () => {
      active = false;
    };
  }, [src]);

  const naturalSize: Size | null =
    naturalSizeHint ?? (image ? { width: image.naturalWidth, height: image.naturalHeight } : null);
  const scale = naturalSize ? fitScale(naturalSize, container) : 0;
  const displaySize =
    naturalSize && scale > 0
      ? { width: naturalSize.width * scale, height: naturalSize.height * scale }
      : null;
  return { status, image, naturalSize, scale, displaySize };
}
