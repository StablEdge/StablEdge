/** 场景里用 DOM 搭元素的小工具：只用 textContent 写文字，不拼 innerHTML。 */

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  parent?: Element,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  parent?.appendChild(node);
  return node;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** 1.6px 描边、24 视框的线条图标；颜色跟 currentColor。 */
export function lineIcon(paths: readonly string[], size: number, parent: Element): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.6");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  parent.appendChild(svg);
  return svg;
}

/** 主色按比例混到透明，用在内联 style 上（跟随 --wna-primary 的明暗取值）。 */
export const brandMix = (percent: number): string =>
  `color-mix(in srgb, var(--wna-primary) ${Math.round(percent)}%, transparent)`;
