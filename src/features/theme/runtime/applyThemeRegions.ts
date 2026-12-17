/**
 * 把主题的区块背景铺到本窗口：`<head>` 末尾一段 `<style data-skin-regions>`。
 *
 * - 高对比（forced-colors）与「减少透明效果」时不铺，系统设置变了自动重铺。
 * - 有模糊时在 canvas 上预先模糊一份（低图形模式跳过模糊，直接用原图），生成的地址
 *   由本模块签发、换主题或清除时撤销；原图地址归主题资源池。
 * - 区块计算与样式文本见 `themeRegions.ts`。
 */
import { useThemeStore } from "../../../stores/themeStore";
import type { ThemeManifest } from "../../../generated/commands";
import { hasAssistantPanel } from "./assistantPanelVeil";
import type { ThemeAssetPool } from "./themeAssetUrls";
import { buildRegionCss, normalizeRegions, type NormalizedRegion } from "./themeRegions";

const STYLE_ATTR = "data-skin-regions";
/** 模糊半径按 1280 宽的显示尺寸折算到原图像素。 */
const BLUR_REFERENCE_WIDTH = 1280;
/** 预模糊时画布最长边；背景本来就要模糊，没必要按原图 2560 去算。 */
const BLUR_CANVAS_MAX_EDGE = 1600;
const BLUR_JPEG_QUALITY = 0.9;
const SUPPRESS_QUERIES = ["(forced-colors: active)", "(prefers-reduced-transparency: reduce)"];

let generation = 0;
const issuedUrls: string[] = [];
let mediaCleanup: (() => void) | null = null;

function styleElement(doc: Document): HTMLStyleElement {
  const existing = doc.head.querySelector<HTMLStyleElement>(`style[${STYLE_ATTR}]`);
  if (existing) return existing;
  const el = doc.createElement("style");
  el.setAttribute(STYLE_ATTR, "");
  doc.head.appendChild(el);
  return el;
}

function removeStyle(doc: Document = document): void {
  doc.head.querySelector(`style[${STYLE_ATTR}]`)?.remove();
}

function revokeUrls(urls: readonly string[]): void {
  for (const url of urls) URL.revokeObjectURL(url);
}

function revokeIssued(): void {
  revokeUrls(issuedUrls.splice(0));
}

/** 系统要求不用透明 / 高对比：不铺。不认识的媒体查询 `matches` 为 false，照常铺。 */
export function regionsSuppressed(): boolean {
  if (typeof matchMedia !== "function") return false;
  return SUPPRESS_QUERIES.some((query) => matchMedia(query).matches);
}

async function loadImage(url: string): Promise<HTMLImageElement | null> {
  const image = new Image();
  image.decoding = "async";
  image.src = url;
  try {
    await image.decode();
    return image;
  } catch {
    return null;
  }
}

/** 在 canvas 上把图模糊一份；四周多画一圈，免得边缘被模糊成半透明。失败返回 null 用原图。 */
async function blurredUrl(url: string, blurPx: number, mime: string): Promise<string | null> {
  if (typeof document === "undefined") return null;
  const image = await loadImage(url);
  if (!image || !image.naturalWidth || !image.naturalHeight) return null;
  const scale = Math.min(
    1,
    BLUR_CANVAS_MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight),
  );
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const radius = (blurPx * width) / BLUR_REFERENCE_WIDTH;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const margin = radius * 2;
  ctx.filter = `blur(${radius}px)`;
  ctx.drawImage(image, -margin, -margin, width + margin * 2, height + margin * 2);
  const type = mime === "image/png" ? "image/png" : "image/jpeg";
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, type, BLUR_JPEG_QUALITY),
  );
  if (!blob) return null;
  const out = URL.createObjectURL(blob);
  issuedUrls.push(out);
  return out;
}

async function regionUrl(region: NormalizedRegion, pool: ThemeAssetPool): Promise<string | null> {
  const url = await pool.url(region.image);
  if (!url) return null;
  const lowGraphics = useThemeStore.getState().lowGraphics;
  if (region.blur <= 0 || lowGraphics) return url;
  const mime = pool.info(region.image)?.mime ?? "image/jpeg";
  return (await blurredUrl(url, region.blur, mime)) ?? url;
}

/** 系统透明 / 高对比设置或低图形模式变了就重铺。 */
function watchEnvironment(rerun: () => void): void {
  mediaCleanup?.();
  const lists =
    typeof matchMedia === "function" ? SUPPRESS_QUERIES.map((query) => matchMedia(query)) : [];
  for (const list of lists) list.addEventListener?.("change", rerun);
  const offLowGraphics = useThemeStore.subscribe((state, prev) => {
    if (state.lowGraphics !== prev.lowGraphics) rerun();
  });
  mediaCleanup = () => {
    for (const list of lists) list.removeEventListener?.("change", rerun);
    offLowGraphics();
  };
}

/** 铺一份主题的区块背景（manifest 为空 = 清掉）。换主题、池子作废时自动放弃。 */
export async function applyThemeRegions(
  manifest: ThemeManifest | null,
  pool: ThemeAssetPool | null,
): Promise<void> {
  const regions = normalizeRegions(manifest?.regions, hasAssistantPanel(manifest?.tokens));
  if (!pool || regions.length === 0) {
    clearThemeRegions();
    return;
  }
  const run = ++generation;
  // 上一份模糊图等新样式写好再撤，重铺时不闪空。
  const previous = issuedUrls.splice(0);
  watchEnvironment(() => void applyThemeRegions(manifest, pool));
  if (regionsSuppressed()) {
    removeStyle();
    revokeUrls(previous);
    return;
  }
  const parts: string[] = [];
  for (const region of regions) {
    const url = await regionUrl(region, pool);
    if (run !== generation || pool.revoked) {
      revokeUrls(previous);
      return;
    }
    if (url) parts.push(buildRegionCss(region, url));
  }
  if (parts.length === 0) removeStyle();
  else styleElement(document).textContent = parts.join("\n");
  revokeUrls(previous);
}

export function clearThemeRegions(): void {
  generation += 1;
  mediaCleanup?.();
  mediaCleanup = null;
  if (typeof document !== "undefined") removeStyle();
  revokeIssued();
}
