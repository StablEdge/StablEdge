import { EXT_TO_ICON, DEFAULT_FILE_ICON } from "./fileIcons.generated";
import { FILE_ICON_DEFAULT_SIZE, SPECIAL_FILE_NAMES } from "./constants";

// 以 ?raw 文本内联各图标 SVG。Material Icon Theme 图标为彩色，必须保留原始
// fill（不同于 LLM 单色图标的 currentColor 方案），故仅注入尺寸、不改颜色。
const RAW_MODULES = import.meta.glob("../../assets/file-icons/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const ICON_RAW: Record<string, string> = {};
for (const [path, raw] of Object.entries(RAW_MODULES)) {
  const base = path
    .split("/")
    .pop()
    ?.replace(/\.svg$/, "");
  if (base) ICON_RAW[base] = raw;
}

/** 由文件名解析图标基名：整名特例 > 扩展名映射 > 默认文件图标。 */
export function resolveFileIconName(fileName: string): string {
  const lower = fileName.toLowerCase();
  const special = SPECIAL_FILE_NAMES[lower];
  if (special) return special;
  const dot = lower.lastIndexOf(".");
  // dot<=0：无扩展名（Dockerfile）或 dotfile（.gitignore），去前导点用整体作键。
  const ext = dot > 0 ? lower.slice(dot + 1) : lower.replace(/^\./, "");
  return EXT_TO_ICON[ext] ?? DEFAULT_FILE_ICON;
}

// 按基名+尺寸缓存，避免文件树与输入框大量节点重复做字符串处理。
const sizedCache = new Map<string, string>();

/** 返回已注入尺寸的彩色 SVG 字符串。 */
export function getSizedFileIconSvg(name: string, size: number): string | null {
  const raw = ICON_RAW[name] ?? ICON_RAW[DEFAULT_FILE_ICON];
  if (!raw) return null;
  const cacheKey = `${name}:${size}`;
  const cached = sizedCache.get(cacheKey);
  if (cached) return cached;
  const out = raw.replace(/<svg\b([^>]*)>/, (_full, attrs: string) => {
    const cleaned = attrs.replace(/\s(?:width|height)="[^"]*"/g, "");
    return `<svg${cleaned} width="${size}" height="${size}" aria-hidden="true" focusable="false">`;
  });
  sizedCache.set(cacheKey, out);
  return out;
}

/** DOM chip 场景使用：由文件名直接得到可插入的 SVG HTML。 */
export function getFileIconSvgHtml(fileName: string, size = FILE_ICON_DEFAULT_SIZE): string | null {
  return getSizedFileIconSvg(resolveFileIconName(fileName), size);
}
