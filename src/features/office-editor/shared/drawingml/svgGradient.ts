import type { GradientFill } from "./types";

export interface SvgGradientDef {
  id: string;
  markup: string;
}

function stopOpacity(alpha: number): string {
  return String(Math.max(0, Math.min(1, alpha)));
}

export function gradientFillUrl(id: string): string {
  return `url(#${id})`;
}

export function svgGradientDef(id: string, gradient: GradientFill | null): SvgGradientDef | null {
  if (!gradient || gradient.stops.length === 0) return null;
  const stops = gradient.stops
    .map(
      (stop) =>
        `<stop offset="${stop.position * 100}%" stop-color="${stop.color.hex}" stop-opacity="${stopOpacity(
          stop.color.alpha,
        )}" />`,
    )
    .join("");
  if (gradient.kind === "radial") {
    return { id, markup: `<radialGradient id="${id}">${stops}</radialGradient>` };
  }
  const angle = gradient.angleDeg ?? 0;
  return {
    id,
    markup: `<linearGradient id="${id}" gradientTransform="rotate(${angle} 0.5 0.5)">${stops}</linearGradient>`,
  };
}
