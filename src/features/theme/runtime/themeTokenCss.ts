/**
 * 把主题的 token 覆盖项写成一段 `:root` 级 CSS：明暗两组，跟着根元素已有的 `.dark` 切换。
 *
 * 宿主导入时已经按白名单与取值语法校验过（`src-tauri/src/theme/tokens.rs`），这里再做一道
 * 防注入的兜底：只认白名单里的变量名，取值里不许出现能跳出声明的字符，`url(` 等外部引用
 * 一律丢弃。阴影的 `none` 归一成 `0 0 #0000`：多层阴影里会把几个 token 拼在一起，
 * `none` 混进逗号列表会让整条声明失效。
 *
 * 毛玻璃类 token（见 BACKDROP_BLUR_TARGETS）只有该模式下取值 > 0px 时才在同一明暗选择器下追加
 * backdrop-filter 规则：静态 CSS 里常驻 `blur(0px)` 也会给每个目标元素建合成层。
 */
import type { ModeTokens } from "../../../generated/commands";
import { USER_THEME_TOKENS, type UserThemeTokenSpec } from "../../../generated/userThemeTokens";
import { ASSISTANT_MESSAGE_CLASS } from "../../../shared/theme/constants";

/** 注入用 `<style>` 的 id；放在 `<head>` 末尾，优先于 index.css 的默认值。 */
export const USER_THEME_STYLE_ID = "se-user-theme";

export const SHADOW_NONE_VALUE = "0 0 #0000";

const LIGHT_SELECTOR = ":root:not(.dark)";
const DARK_SELECTOR = ":root.dark";
const MAX_VALUE_CHARS = 512;
/** 能跳出声明 / 规则或引入外部资源的写法。 */
const UNSAFE_VALUE =
  /[;{}<>\\"'`@]|\/\*|url\s*\(|expression\s*\(|image\s*\(|image-set\s*\(|src\s*\(/i;
// eslint-disable-next-line no-control-regex -- 就是要拦控制字符
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
/** 宿主只收 px 长度；认不出的写法一律当成不开毛玻璃。 */
const PX_LENGTH = /^(\d+(?:\.\d+)?)px$/;

/** 毛玻璃 token → 作用的选择器。新增毛玻璃类 token 只加数据，不在组件里写分支。 */
export const BACKDROP_BLUR_TARGETS: ReadonlyArray<{ token: string; selector: string }> = [
  { token: "--assistant-message-blur", selector: `.${ASSISTANT_MESSAGE_CLASS}` },
];

const TOKEN_BY_NAME: ReadonlyMap<string, UserThemeTokenSpec> = new Map(
  USER_THEME_TOKENS.map((spec) => [spec.name, spec]),
);

export function findUserThemeToken(name: string): UserThemeTokenSpec | null {
  return TOKEN_BY_NAME.get(name) ?? null;
}

/** 单个取值能否写进样式表；能写返回归一后的文本，否则 null。 */
export function sanitizeTokenValue(spec: UserThemeTokenSpec, raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > MAX_VALUE_CHARS) return null;
  if (CONTROL_CHARS.test(value) || UNSAFE_VALUE.test(value)) return null;
  if (spec.kind === "shadow" && value.toLowerCase() === "none") return SHADOW_NONE_VALUE;
  return value;
}

export type TokenDeclarations = Array<[name: string, value: string]>;

/** 一个模式（明 / 暗）里能写进去的声明，按白名单顺序排，输出稳定。 */
export function tokenDeclarations(map: ModeTokens["light"] | undefined): TokenDeclarations {
  if (!map) return [];
  const out: TokenDeclarations = [];
  for (const spec of USER_THEME_TOKENS) {
    if (!Object.prototype.hasOwnProperty.call(map, spec.name)) continue;
    const value = sanitizeTokenValue(spec, map[spec.name]);
    if (value !== null) out.push([spec.name, value]);
  }
  return out;
}

function block(selector: string, declarations: TokenDeclarations): string {
  if (declarations.length === 0) return "";
  const body = declarations.map(([name, value]) => `  ${name}: ${value};`).join("\n");
  return `${selector} {\n${body}\n}\n`;
}

function blurRules(modeSelector: string, declarations: TokenDeclarations): string {
  const values = new Map(declarations);
  let out = "";
  for (const { token, selector } of BACKDROP_BLUR_TARGETS) {
    const match = PX_LENGTH.exec(values.get(token) ?? "");
    if (!match || Number(match[1]) <= 0) continue;
    const filter = `blur(var(${token}))`;
    const body = `  -webkit-backdrop-filter: ${filter};\n  backdrop-filter: ${filter};`;
    out += `${modeSelector} ${selector} {\n${body}\n}\n`;
  }
  return out;
}

function modeCss(selector: string, declarations: TokenDeclarations): string {
  return block(selector, declarations) + blurRules(selector, declarations);
}

/** 整段样式文本；没有任何覆盖项时为空串。 */
export function buildThemeTokenCss(tokens: ModeTokens | null | undefined): string {
  if (!tokens) return "";
  return (
    modeCss(LIGHT_SELECTOR, tokenDeclarations(tokens.light)) +
    modeCss(DARK_SELECTOR, tokenDeclarations(tokens.dark))
  );
}

/** 写入（或清空）`<head>` 末尾的主题样式；空文本时移除节点。返回节点或 null。 */
export function writeThemeStyle(css: string, doc: Document = document): HTMLStyleElement | null {
  let el = doc.getElementById(USER_THEME_STYLE_ID) as HTMLStyleElement | null;
  if (!css) {
    el?.remove();
    return null;
  }
  if (!el) {
    el = doc.createElement("style");
    el.id = USER_THEME_STYLE_ID;
  }
  // 每次都挪到最后：后插入的样式（懒加载的 CSS chunk）不应盖过主题。
  doc.head.appendChild(el);
  if (el.textContent !== css) el.textContent = css;
  return el;
}

export function readThemeStyleElement(doc: Document = document): HTMLStyleElement | null {
  return doc.getElementById(USER_THEME_STYLE_ID) as HTMLStyleElement | null;
}
