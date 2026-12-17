/**
 * 安装器外壳的品牌渲染器（白标 Q-278，实现契约 §3）。
 *
 * 输入 NormalizedBrand（scripts/brand/load.mjs）和所选预置主题 brand/presets/installer/<theme>.json，输出：
 *   - installer/ui/brand.generated.js：window.__BRAND__，产品名、标志、主视觉、署名、明暗、文案覆盖；
 *   - installer/ui/brand.generated.css：只写 CSS 变量覆盖（主色、按钮文字色、品牌球配色、背景光晕）；
 *   - installer/src/brand_generated.rs：外壳 Rust 侧的显示名与三个法律链接。
 * 各主题的差别全部写在预置 json 的字段里，这里不出现主题名或品牌名分支；显隐规则在 installer/ui/styles.css。
 * 素材（标志 SVG、主视觉 PNG/SVG）的格式在这里校验，图片以 data URL 嵌进生成物，不复制文件。
 */
import fs from "node:fs";
import path from "node:path";

import {
  MODES,
  ORB_VARS,
  ORB_VOID_FIELDS,
  assertColor,
  assertKnownFields,
  assertObject,
  assertText,
  fail,
  readHero,
  readLogo,
  validateColors,
  validateOrb,
} from "./installer-assets.mjs";

export { BrandInstallerError, MAX_IMAGE_BYTES, LOGO_VIEWBOX } from "./installer-assets.mjs";

export const OUTPUT_JS = "installer/ui/brand.generated.js";
export const OUTPUT_CSS = "installer/ui/brand.generated.css";
export const OUTPUT_RS = "installer/src/brand_generated.rs";
export const PRESETS_DIR = "brand/presets/installer";
const PRESET_EXT = ".json";
const GENERATED_NOTE = "由 scripts/brand-apply.mjs 生成，勿手改。";

/** Powered by 的署名固定是底层产品，不随品牌变（对齐稿 §3.3）。 */
export const POWERED_BY_NAME = "StablEdge";
export const LOGO_NONE = "none";
export const HERO_ORB = "orb";
export const HERO_NONE = "none";
export const SCHEMES = Object.freeze(["system", "light", "dark"]);
export const LINK_KEYS = Object.freeze(["terms", "privacy", "download"]);

/**
 * brand.json 的 installer.copy 字段 → 外壳 locale 键。副标题在界面上拆成普通段和渐变强调段
 * （完成页另有后缀段）；覆盖时整句写进第一段，其余段清空。只开放 zh-CN 与 en-US。
 */
export const COPY_LOCALES = Object.freeze(["zh-CN", "en-US"]);
export const COPY_KEYS = Object.freeze({
  welcomeTagline: Object.freeze(["welcome.taglinePre", "welcome.taglineEm"]),
  doneTagline: Object.freeze(["done.taglinePre", "done.taglineEm", "done.taglinePost"]),
});

const PRESET_FLAGS = Object.freeze(["showOrb", "showLogo", "titleGradient"]);
const PRESET_FIELDS = Object.freeze([
  "description",
  "scheme",
  "colors",
  "onPrimary",
  "orb",
  ...PRESET_FLAGS,
]);

/** 主色的派生比例（%，与设计稿 brand-mock.js 一致）：浅色选中底、深色选中底、底部光晕。 */
const PRIMARY_BG_LIGHT_PERCENT = 12;
const PRIMARY_BG_DARK_PERCENT = 18;
const PANE_GLOW_PERCENT = 12;
const MIX_WHITE = "#fff";
const MIX_TRANSPARENT = "transparent";

const SELECTOR_ROOT = ":root";
const SELECTOR_ORB = ".orb";
const MODE_SELECTORS = Object.freeze({ light: "body:not(.dark)", dark: "body.dark" });
const CSS_SELECTOR_ORDER = Object.freeze([
  SELECTOR_ROOT,
  MODE_SELECTORS.light,
  MODE_SELECTORS.dark,
  SELECTOR_ORB,
]);
const CSS_HEADER = `/* ${GENERATED_NOTE}只写 CSS 变量覆盖，显隐规则在 styles.css。 */`;

const JS_INDENT = "  ";
const JS_IDENT_RE = /^[A-Za-z_$][\w$]*$/;
const HTTPS_RE = /^https:\/\/[^\s"\\]+$/;
/** rustfmt 的 max_width：超出时把右值折到下一行（与 installer/src/constants.rs 的长常量同一写法）。 */
const RUST_MAX_WIDTH = 100;
const RUST_INDENT = "    ";

// ── 预置主题 ─────────────────────────────────────────────────

/** 可选主题 = 预置目录里的 json 文件名；主题名只出现在文件名里，代码不认具体名字。 */
export function listThemes(repoRoot) {
  return fs
    .readdirSync(path.join(repoRoot, PRESETS_DIR))
    .filter((name) => name.endsWith(PRESET_EXT))
    .map((name) => path.basename(name, PRESET_EXT))
    .sort();
}

export function loadPreset(repoRoot, theme) {
  const themes = listThemes(repoRoot);
  if (!themes.includes(theme)) {
    fail(
      "brand.installer.theme",
      `必须是 ${themes.join(" / ")} 之一，实际为 ${JSON.stringify(theme)}`,
    );
  }
  const label = `${PRESETS_DIR}/${theme}${PRESET_EXT}`;
  const preset = JSON.parse(fs.readFileSync(path.join(repoRoot, label), "utf8"));
  validatePreset(preset, label);
  return preset;
}

function validatePreset(preset, label) {
  assertObject(preset, label);
  assertKnownFields(preset, PRESET_FIELDS, label);
  if (!SCHEMES.includes(preset.scheme))
    fail(`${label}.scheme`, `必须是 ${SCHEMES.join(" / ")} 之一`);
  validateColors(preset.colors, `${label}.colors`);
  validateOrb(preset.orb, `${label}.orb`);
  if (preset.onPrimary !== null) {
    assertObject(preset.onPrimary, `${label}.onPrimary`);
    assertKnownFields(preset.onPrimary, MODES, `${label}.onPrimary`);
    for (const [mode, color] of Object.entries(preset.onPrimary)) {
      if (color !== null) assertColor(color, `${label}.onPrimary.${mode}`);
    }
  }
  for (const flag of PRESET_FLAGS) {
    if (typeof preset[flag] !== "boolean") fail(`${label}.${flag}`, "必须是 true 或 false");
  }
}

// ── 字段校验 ─────────────────────────────────────────────────

function validateLinks(links) {
  const where = "brand.legalLinks";
  assertObject(links, where);
  const out = {};
  for (const key of LINK_KEYS) {
    const url = links[key];
    if (typeof url !== "string" || !HTTPS_RE.test(url))
      fail(`${where}.${key}`, "必须是 https 地址");
    out[key] = url;
  }
  return out;
}

function validateCopy(copy, where) {
  if (copy === null || copy === undefined) return {};
  assertObject(copy, where);
  assertKnownFields(copy, COPY_LOCALES, where);
  const out = {};
  for (const [locale, fields] of Object.entries(copy)) {
    assertObject(fields, `${where}.${locale}`);
    assertKnownFields(fields, Object.keys(COPY_KEYS), `${where}.${locale}`);
    const table = {};
    for (const [field, text] of Object.entries(fields)) {
      assertText(text, `${where}.${locale}.${field}`);
      COPY_KEYS[field].forEach((key, i) => {
        table[key] = i === 0 ? text : "";
      });
    }
    if (Object.keys(table).length > 0) out[locale] = table;
  }
  return out;
}

/** null 跟主题的 showLogo；"none" 隐藏；其余是 SVG 路径，内容嵌进 #logo symbol。 */
function resolveLogo(logo, brandDir, preset) {
  if (logo === null || logo === undefined) return preset.showLogo ? null : LOGO_NONE;
  if (logo === LOGO_NONE) return LOGO_NONE;
  return readLogo(path.resolve(brandDir, logo), "brand.installer.logo");
}

/** null 跟主题的 showOrb；其余是 PNG / SVG 路径，以 data URL 替换品牌球。 */
function resolveHero(hero, brandDir, preset) {
  if (hero === null || hero === undefined) return preset.showOrb ? HERO_ORB : HERO_NONE;
  return readHero(path.resolve(brandDir, hero), "brand.installer.hero");
}

// ── 输出 ─────────────────────────────────────────────────────

/** 对象字面量照 prettier 的写法展开：有一个键要加引号就全加，空对象写成 {}。 */
function jsLiteral(value, depth) {
  if (value === null || typeof value === "boolean") return String(value);
  if (typeof value === "string") return JSON.stringify(value);
  const keys = Object.keys(value);
  if (keys.length === 0) return "{}";
  const quote = keys.some((key) => !JS_IDENT_RE.test(key));
  const pad = JS_INDENT.repeat(depth + 1);
  const lines = keys.map(
    (key) => `${pad}${quote ? JSON.stringify(key) : key}: ${jsLiteral(value[key], depth + 1)},`,
  );
  return `{\n${lines.join("\n")}\n${JS_INDENT.repeat(depth)}}`;
}

function renderJs(data) {
  return [
    `// ${GENERATED_NOTE}外壳界面由 brand.js 读取，见 scripts/brand/renderers/installer.mjs。`,
    '"use strict";',
    `window.__BRAND__ = Object.freeze(${jsLiteral(data, 0)});`,
    "",
  ].join("\n");
}

const mix = (color, percent, base) => `color-mix(in srgb, ${color} ${percent}%, ${base})`;

function renderCss(theme) {
  const blocks = new Map(CSS_SELECTOR_ORDER.map((selector) => [selector, []]));
  const put = (selector, name, value) => blocks.get(selector).push(`  ${name}: ${value};`);
  const colors = theme.colors;
  if (colors) {
    const darkPrimary = colors.darkPrimary ?? colors.primary;
    const darkHover = colors.darkPrimaryHover ?? colors.primaryHover;
    const glow = mix(colors.primary, PANE_GLOW_PERCENT, MIX_TRANSPARENT);
    put(SELECTOR_ROOT, "--brand-500", colors.primary);
    put(SELECTOR_ROOT, "--brand-400", colors.primaryHover);
    put(MODE_SELECTORS.light, "--wna-primary", colors.primary);
    put(
      MODE_SELECTORS.light,
      "--wna-primary-bg",
      mix(colors.primary, PRIMARY_BG_LIGHT_PERCENT, MIX_WHITE),
    );
    put(MODE_SELECTORS.light, "--pane-glow", glow);
    put(MODE_SELECTORS.dark, "--brand-500", darkPrimary);
    put(MODE_SELECTORS.dark, "--brand-400", darkHover);
    put(MODE_SELECTORS.dark, "--wna-primary", darkHover);
    put(
      MODE_SELECTORS.dark,
      "--wna-primary-bg",
      mix(darkPrimary, PRIMARY_BG_DARK_PERCENT, MIX_TRANSPARENT),
    );
    put(MODE_SELECTORS.dark, "--pane-glow", glow);
  }
  for (const mode of MODES) {
    const color = theme.onPrimary?.[mode];
    if (color) put(MODE_SELECTORS[mode], "--on-primary", color);
  }
  for (const [field, name] of Object.entries(ORB_VARS)) {
    if (theme.orb[field]) put(SELECTOR_ORB, name, theme.orb[field]);
  }
  for (const [field, mode] of Object.entries(ORB_VOID_FIELDS)) {
    if (theme.orb[field]) put(MODE_SELECTORS[mode], "--orb-void", theme.orb[field]);
  }
  const rules = [...blocks]
    .filter(([, decls]) => decls.length > 0)
    .map(([selector, decls]) => `${selector} {\n${decls.join("\n")}\n}`);
  return [CSS_HEADER, ...rules, ""].join("\n");
}

const rustString = (value) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

function rustConst(doc, name, value) {
  const head = `pub const ${name}: &str =`;
  const literal = rustString(value);
  const oneLine = `${head} ${literal};`;
  const body = oneLine.length <= RUST_MAX_WIDTH ? oneLine : `${head}\n${RUST_INDENT}${literal};`;
  return `/// ${doc}\n${body}`;
}

function renderRs(displayName, links) {
  return [
    `//! ${GENERATED_NOTE}`,
    "//! 外壳的品牌显示名与法律链接；身份常量（安装目录、卸载键、Run 值名等）不在这里，见 `constants.rs`。",
    "",
    rustConst("窗口标题里的产品显示名。", "DISPLAY_NAME", displayName),
    rustConst("欢迎页「用户协议」链接。", "TERMS_URL", links.terms),
    rustConst("欢迎页「隐私政策」链接。", "PRIVACY_URL", links.privacy),
    rustConst("拦截页「下载最新版」链接。", "DOWNLOAD_URL", links.download),
    "",
  ].join("\n");
}

/**
 * 契约 §3 的渲染器入口。
 * @param brand NormalizedBrand（installer.* 已按缺省值补齐；路径相对 brand.brandDir）
 * @param ctx `{ repoRoot }`
 * @returns `Array<{ path, content }>`，path 为仓库相对路径
 */
export function render(brand, ctx) {
  const installer = brand.installer ?? {};
  const preset = loadPreset(ctx.repoRoot, installer.theme);
  const displayName = assertText(brand.displayName, "brand.displayName");
  const legalLinks = validateLinks(brand.legalLinks);
  if (typeof brand.poweredBy !== "boolean") fail("brand.poweredBy", "必须是 true 或 false");
  const theme = {
    colors: validateColors(installer.colors, "brand.installer.colors") ?? preset.colors,
    onPrimary: preset.onPrimary,
    orb: { ...preset.orb, ...validateOrb(installer.orb, "brand.installer.orb") },
  };
  const data = {
    displayName,
    scheme: preset.scheme,
    logo: resolveLogo(installer.logo, brand.brandDir, preset),
    hero: resolveHero(installer.hero, brand.brandDir, preset),
    titleGradient: preset.titleGradient,
    poweredBy: brand.poweredBy,
    poweredByName: POWERED_BY_NAME,
    legalLinks,
    copy: validateCopy(installer.copy, "brand.installer.copy"),
  };
  return [
    { path: OUTPUT_JS, content: renderJs(data) },
    { path: OUTPUT_CSS, content: renderCss(theme) },
    { path: OUTPUT_RS, content: renderRs(displayName, legalLinks) },
  ];
}
