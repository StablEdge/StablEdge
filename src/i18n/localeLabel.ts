/**
 * 语言菜单里每种语言用它自己的文字写名字（العربية、বাংলা、ไทย…）。系统里没有这种文字的字体时，
 * 这一行会画成空白，认不出是哪种语言（Fedora 44 默认就缺阿拉伯、孟加拉、泰文字体；Linux 安装包
 * 把字体列成推荐依赖，但用户可以不装，别的发行版也不一定有）。
 *
 * 这里在显示前先试画：名字里的字母只要有一个画不出来，这一行就退回英文名（`LOCALE_ENGLISH_NAMES`）。
 * 判定只看「这段文字画不画得出来」，不按系统名字写死；字体齐全时（包括 Windows、macOS）原样显示。
 *
 * 试画用一块离屏 canvas，字体取界面正文的 font-family，和界面走同一套字体回退。某个字母画出来
 * 一点墨都没有，或者和一个 Unicode 未分配码位（没有任何字体收录，只能画成缺字的样子）画得一模一样，
 * 就算画不出来。拿不到 canvas（jsdom、node 测试环境）或试画出错时，一律按画得出来处理，显示不变。
 */
import { LOCALE_ENGLISH_NAMES, type AppLocale } from "./constants";

/** 判断单个字符画不画得出来。 */
export type GlyphProbe = (char: string) => boolean;

/** 只检查字母：标点、空格、括号本来就画得出来；组合附标单独画可能没墨，不拿来判定。 */
const LETTER_RE = /\p{L}/u;

/** 试画字号：够大，不同字形的像素才分得开。 */
const PROBE_FONT_PX = 32;
const PROBE_WIDTH_PX = PROBE_FONT_PX * 3;
const PROBE_HEIGHT_PX = PROBE_FONT_PX * 2;
/** Unicode 未分配码位（希腊文区块里的空位），任何字体都不收，用它画出「缺字」的样子。 */
const UNASSIGNED_CHAR = "\u0378";

/** `name` 里的字母是否都画得出来；没有字母时算画得出来。 */
export function textRenders(name: string, canDraw: GlyphProbe): boolean {
  for (const char of name) {
    if (LETTER_RE.test(char) && !canDraw(char)) return false;
  }
  return true;
}

/** 语言菜单里这种语言显示什么：本族名字画得出来就原样用，否则用英文名。 */
export function localeMenuLabel(
  locale: AppLocale,
  nativeName: string,
  canDraw: GlyphProbe = canvasGlyphProbe,
): string {
  return textRenders(nativeName, canDraw) ? nativeName : LOCALE_ENGLISH_NAMES[locale];
}

interface ProbeCanvas {
  ctx: CanvasRenderingContext2D;
  /** 未分配码位画出来的像素，即本机「缺字」的样子（可能是方框，也可能什么都没画）。 */
  missing: Uint8ClampedArray;
}

/** `undefined` 表示还没开过；`null` 表示本环境拿不到 canvas。 */
let probeCanvas: ProbeCanvas | null | undefined;
const verdictByChar = new Map<string, boolean>();

function bodyFontFamily(): string {
  const family = document.body ? getComputedStyle(document.body).fontFamily : "";
  return family || "sans-serif";
}

function drawChar(ctx: CanvasRenderingContext2D, char: string): Uint8ClampedArray {
  ctx.clearRect(0, 0, PROBE_WIDTH_PX, PROBE_HEIGHT_PX);
  // 四周留半个字号的边：泰文声调符号、孟加拉文元音符号会伸出 em 框。
  ctx.fillText(char, PROBE_FONT_PX / 2, PROBE_FONT_PX / 2);
  return ctx.getImageData(0, 0, PROBE_WIDTH_PX, PROBE_HEIGHT_PX).data;
}

function hasInk(pixels: Uint8ClampedArray): boolean {
  for (let i = 3; i < pixels.length; i += 4) {
    if (pixels[i] !== 0) return true;
  }
  return false;
}

function samePixels(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function openProbeCanvas(): ProbeCanvas | null {
  if (typeof document === "undefined") return null;
  try {
    const canvas = document.createElement("canvas");
    canvas.width = PROBE_WIDTH_PX;
    canvas.height = PROBE_HEIGHT_PX;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.font = `${PROBE_FONT_PX}px ${bodyFontFamily()}`;
    // 填充色用 canvas 默认的不透明黑，只看 alpha 通道有没有墨。
    ctx.textBaseline = "top";
    return { ctx, missing: drawChar(ctx, UNASSIGNED_CHAR) };
  } catch {
    return null;
  }
}

/** 默认的试画：整个进程只开一块 canvas，结果按字符缓存。 */
export function canvasGlyphProbe(char: string): boolean {
  if (probeCanvas === undefined) probeCanvas = openProbeCanvas();
  if (!probeCanvas) return true;
  const cached = verdictByChar.get(char);
  if (cached !== undefined) return cached;
  let verdict: boolean;
  try {
    const pixels = drawChar(probeCanvas.ctx, char);
    verdict = hasInk(pixels) && !samePixels(pixels, probeCanvas.missing);
  } catch {
    verdict = true;
  }
  verdictByChar.set(char, verdict);
  return verdict;
}

/** 测试用：丢掉试画用的 canvas 和缓存，下次重新开。 */
export function resetGlyphProbeForTest(): void {
  probeCanvas = undefined;
  verdictByChar.clear();
}
