import { HARMONY_FONT_FAMILY } from "../../../../shared/theme/harmonyFont";

/**
 * 字体下拉里标「未安装」用的本机字体检测（L9）。
 *
 * 浏览器没有列出本机字体的同步接口（`queryLocalFonts` 要权限弹窗），这里用通行的测宽法：
 * 同一串文字先用三种泛称字体（monospace / serif / sans-serif）各量一次宽度，再用「目标字体,
 * 泛称字体」量；目标字体没装时会落回泛称字体，三次宽度都和基准一样，只要有一次不同就是装了。
 * 文字里同时放拉丁字母和汉字，中文字体和西文字体都能量出差别。
 *
 * - 泛称字体、`var(...)` 和应用自带的 HarmonyOS Sans 不检测，一律当作可用；
 * - 量不了（拿不到 canvas 2D 上下文，例如测试环境）时也当作可用，宁可不标也不误标；
 * - 结果按字体名缓存在模块里：本机字体在一次运行里不会变，下拉每次展开都不用重量。
 */

const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "emoji",
  "math",
  "fangsong",
  "-apple-system",
  "blinkmacsystemfont",
]);

const BASELINES = ["monospace", "serif", "sans-serif"] as const;
const SAMPLE_TEXT = "mmmmmmmmmmlli WwQq 永和中文字体";
const SAMPLE_SIZE = "72px";

const cache = new Map<string, boolean>();
let context: CanvasRenderingContext2D | null | undefined;

function measureContext(): CanvasRenderingContext2D | null {
  if (context !== undefined) return context;
  try {
    context =
      typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  } catch {
    context = null;
  }
  return context;
}

/** 字体栈里需要检测的具体字体名（去引号、去掉泛称和变量）。 */
export function concreteFontNames(stack: string): string[] {
  return stack
    .split(",")
    .map((part) => part.trim().replace(/^['"]|['"]$/g, ""))
    .filter((name) => {
      if (!name || name.startsWith("var(")) return false;
      const lower = name.toLowerCase();
      if (GENERIC_FAMILIES.has(lower) || lower.startsWith("ui-")) return false;
      return name !== HARMONY_FONT_FAMILY;
    });
}

function widthOf(ctx: CanvasRenderingContext2D, family: string): number {
  ctx.font = `${SAMPLE_SIZE} ${family}`;
  return ctx.measureText(SAMPLE_TEXT).width;
}

/** 单个字体是否装在本机；量不了时返回 true。 */
export function isFontInstalled(name: string): boolean {
  const cached = cache.get(name);
  if (cached !== undefined) return cached;
  const ctx = measureContext();
  if (!ctx) return true;
  const quoted = `"${name.replace(/"/g, '\\"')}"`;
  const installed = BASELINES.some(
    (base) => widthOf(ctx, `${quoted}, ${base}`) !== widthOf(ctx, base),
  );
  cache.set(name, installed);
  return installed;
}

/**
 * 字体栈是否能用上至少一个具体字体：栈里任一具体字体装了就算装了；栈里只有泛称字体 /
 * 变量 / 应用自带字体时返回 true。
 */
export function isFontStackInstalled(stack: string | null | undefined): boolean {
  if (!stack) return true;
  const names = concreteFontNames(stack);
  return names.length === 0 || names.some(isFontInstalled);
}
