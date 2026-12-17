import { useEffect, useState } from "react";

export interface SpotlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

function targetSelector(target: string): string {
  return `[data-usage-intro-target="${target}"]`;
}

/** 锚点不存在或还没展开（宽或高为 0）时返回 null。 */
function measureTarget(target: string): SpotlightRect | null {
  if (!target) return null;
  const el = document.querySelector(targetSelector(target));
  if (!el) return null;
  const box = el.getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return null;
  return {
    top: box.top,
    left: box.left,
    width: box.width,
    height: box.height,
  };
}

/** 锚点在页面上看得见（存在且有尺寸）。 */
export function isIntroTargetVisible(target: string): boolean {
  return measureTarget(target) !== null;
}

function sameRects(a: (SpotlightRect | null)[], b: (SpotlightRect | null)[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((rect, i) => {
    const other = b[i];
    if (!rect || !other) return rect === other;
    return (
      rect.top === other.top &&
      rect.left === other.left &&
      rect.width === other.width &&
      rect.height === other.height
    );
  });
}

/**
 * 读取并订阅一组 spotlight 锚点的 viewport 矩形，顺序与 `targets` 一致。
 * 锚点尺寸变化（例如 Demo 里一栏正在展开）时跟着更新。
 */
export function useSpotlightRects(
  targets: readonly string[],
  active: boolean,
): (SpotlightRect | null)[] {
  const [rects, setRects] = useState<(SpotlightRect | null)[]>([]);
  const key = targets.join("\n");

  useEffect(() => {
    const list = key ? key.split("\n") : [];
    if (!active) {
      setRects([]);
      return undefined;
    }

    const update = () => {
      const next = list.map(measureTarget);
      setRects((prev) => (sameRects(prev, next) ? prev : next));
    };

    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);

    const observer = new ResizeObserver(update);
    for (const target of list) {
      const el = target ? document.querySelector(targetSelector(target)) : null;
      if (el) observer.observe(el);
    }

    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      observer.disconnect();
    };
  }, [key, active]);

  return rects;
}
