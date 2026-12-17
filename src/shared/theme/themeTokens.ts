/**
 * 非 DOM 渲染器（Ant Design、xterm、Monaco、Canvas）读取的主题变量名。
 * 色值只存在于 index.css 的 :root / .dark，这里只放名字。
 */
export const THEME_TOKEN = {
  PRIMARY: "--wna-primary",
  FG: "--fg",
  FG_SECONDARY: "--fg-secondary",
  FG_SUBTLE: "--fg-subtle",
  SURFACE: "--surface",
  SCROLLBAR_THUMB: "--scrollbar-thumb",
  SCROLLBAR_THUMB_HOVER: "--scrollbar-thumb-hover",
  SCROLLBAR_THUMB_ACTIVE: "--scrollbar-thumb-active",
  TERMINAL_FG: "--terminal-fg",
  TERMINAL_CURSOR: "--terminal-cursor",
  TERMINAL_SELECTION: "--terminal-selection",
} as const;

/**
 * 读到可交给 Ant Design / Canvas 的具体颜色。
 * 浅色主色是 `var(--brand-500)` 这种别名，`getPropertyValue` 不会把它展开成色值，
 * 所以别名要挂到一个真实元素上再读计算后的 `color`。
 */
export function readThemeColor(name: string): string {
  if (typeof document === "undefined") return "";
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (!raw) return "";
  if (!raw.includes("var(")) return raw;
  const probe = document.createElement("span");
  probe.style.color = `var(${name})`;
  document.documentElement.appendChild(probe);
  const resolved = getComputedStyle(probe).color.trim();
  probe.remove();
  return resolved;
}

const HEX_SHORT = /^#([0-9a-f]{3,4})$/i;
const HEX_LONG = /^#([0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_FN = /^rgba?\(\s*([^)]+)\)$/i;

function hexByte(value: number): string {
  return Math.round(Math.min(255, Math.max(0, value)))
    .toString(16)
    .padStart(2, "0");
}

function parseChannel(raw: string): number | null {
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return null;
  return raw.trim().endsWith("%") ? (value / 100) * 255 : value;
}

function parseAlpha(raw: string): number | null {
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return null;
  return raw.trim().endsWith("%") ? value / 100 : value;
}

/**
 * 把 `#rgb(a)`、`#rrggbb(aa)`、`rgb()`、`rgba()`（逗号或空格写法）转成 `#rrggbb` / `#rrggbbaa`。
 * Monaco 只认十六进制；其他写法返回 null，由调用方回退到内置色。
 */
export function cssColorToHex(raw: string): string | null {
  const value = raw.trim();
  const short = HEX_SHORT.exec(value);
  if (short) {
    return `#${[...short[1]].map((c) => c + c).join("")}`.toLowerCase();
  }
  if (HEX_LONG.test(value)) return value.toLowerCase();
  const fn = RGB_FN.exec(value);
  if (!fn) return null;
  const [channels, alphaPart] = fn[1].split("/");
  const parts = channels.split(/[\s,]+/).filter(Boolean);
  const alphaRaw = alphaPart ?? parts[3];
  if (parts.length < 3 || parts.length > (alphaPart === undefined ? 4 : 3)) return null;
  const rgb = parts.slice(0, 3).map(parseChannel);
  if (rgb.some((c) => c === null)) return null;
  const hex = `#${rgb.map((c) => hexByte(c ?? 0)).join("")}`;
  if (alphaRaw === undefined) return hex;
  const alpha = parseAlpha(alphaRaw);
  if (alpha === null) return null;
  return alpha >= 1 ? hex : `${hex}${hexByte(alpha * 255)}`;
}

/** 读主题变量并转成十六进制色；变量没定义或写法认不出时返回 null。 */
export function readThemeHexColor(name: string): string | null {
  const raw = readThemeColor(name);
  if (!raw) return null;
  const direct = cssColorToHex(raw);
  if (direct || typeof document === "undefined") return direct;
  // hsl()、颜色名等写法交给浏览器算成 rgb() 再转。
  const probe = document.createElement("span");
  probe.style.color = raw;
  // 浏览器不认的写法赋不上，算出来会是继承色，不能当成主题色。
  if (!probe.style.color) return null;
  document.documentElement.appendChild(probe);
  const computed = getComputedStyle(probe).color.trim();
  probe.remove();
  return computed ? cssColorToHex(computed) : null;
}
