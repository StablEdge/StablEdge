// 读品牌目录里的 brand.json，校验后返回补齐缺省值的 NormalizedBrand。
// 规则见实现契约 §2：身份层锁死、非默认品牌必须显式写 updater.mode、引用的文件必须存在。
// 文件格式（BMP 尺寸、ICO 头、图片大小）由各渲染器自己校验。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  BRAND_FILE,
  BUNDLE_ICON_FILES,
  COLOR_KEYS_OPTIONAL,
  COLOR_KEYS_REQUIRED,
  DEFAULT_BRAND_DIR,
  DEFAULT_BRAND_ID,
  DEFAULT_INSTALLER_THEME,
  DISPLAY_TEXT_KEYS,
  ENV_BRAND,
  ENV_UPDATER_ENDPOINT,
  HEX_COLOR,
  IDENTITY_LOCK_MESSAGE,
  INSTALLER_COPY_KEYS,
  INSTALLER_COPY_LOCALES,
  INSTALLER_LOGO_NONE,
  INSTALLER_THEMES,
  LEGAL_LINK_KEYS,
  LOCKED_IDENTITY,
  NSIS_IMAGE_KEYS,
  OFFICIAL_UPDATE_DOMAINS,
  ORB_KEYS,
  SCHEMA_VERSION,
  UPDATER_MODE,
  UPDATER_MODES,
} from "./constants.mjs";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const TOP_LEVEL_KEYS = Object.freeze([
  "schemaVersion",
  "id",
  ...DISPLAY_TEXT_KEYS,
  "icons",
  "aboutLogo",
  "license",
  "legalLinks",
  "poweredBy",
  "updater",
  "installer",
  "identity",
]);
const INSTALLER_KEYS = Object.freeze(["theme", "colors", "orb", "logo", "hero", "copy", "nsis"]);
const COLOR_KEYS = Object.freeze([...COLOR_KEYS_REQUIRED, ...COLOR_KEYS_OPTIONAL]);
const LOGO_EXTENSIONS = Object.freeze([".svg"]);
const HERO_EXTENSIONS = Object.freeze([".png", ".svg"]);

/** 品牌配置不合法：messages 列出全部问题，一次报齐。 */
export class BrandError extends Error {
  constructor(messages) {
    super(`品牌配置不合法：\n  - ${messages.join("\n  - ")}`);
    this.name = "BrandError";
    this.messages = messages;
  }
}

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function unknownKeys(object, allowed, where, problems) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) problems.push(`${where}.${key}：未知字段`);
  }
}

/** 相对品牌目录的路径 → 绝对路径。 */
export function resolveBrandPath(brand, relative) {
  return path.resolve(brand.brandDir, relative);
}

function checkFile(brandDir, value, where, problems, extensions = null) {
  if (value === null) return;
  if (typeof value !== "string" || value.trim() === "") {
    problems.push(`${where}：必须是相对品牌目录的文件路径或 null`);
    return;
  }
  if (extensions && !extensions.includes(path.extname(value).toLowerCase())) {
    problems.push(`${where}：只接受 ${extensions.join(" / ")} 文件（${value}）`);
  }
  const full = path.resolve(brandDir, value);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    problems.push(`${where}：文件不存在（${value}）`);
  }
}

function normalizeText(raw, key, problems) {
  if (!has(raw, key)) return "";
  if (typeof raw[key] !== "string") problems.push(`${key}：必须是字符串`);
  return typeof raw[key] === "string" ? raw[key].trim() : "";
}

function normalizeIcons(raw, brandDir, problems) {
  const icons = isPlainObject(raw.icons) ? raw.icons : { dir: null };
  if (has(raw, "icons") && !isPlainObject(raw.icons)) problems.push("icons：必须是对象");
  const dir = icons.dir ?? null;
  if (dir === null) return { dir: null };
  if (typeof dir !== "string" || dir.trim() === "") {
    problems.push("icons.dir：必须是相对品牌目录的目录路径或 null");
    return { dir: null };
  }
  for (const file of BUNDLE_ICON_FILES) {
    checkFile(brandDir, path.join(dir, file), `icons.dir/${file}`, problems);
  }
  return { dir };
}

function normalizeColors(colors, problems) {
  if (colors === null || colors === undefined) return null;
  if (!isPlainObject(colors)) {
    problems.push("installer.colors：必须是对象或 null");
    return null;
  }
  unknownKeys(colors, COLOR_KEYS, "installer.colors", problems);
  for (const key of COLOR_KEYS_REQUIRED) {
    if (!has(colors, key)) problems.push(`installer.colors.${key}：缺少`);
  }
  for (const [key, value] of Object.entries(colors)) {
    if (!HEX_COLOR.test(String(value))) problems.push(`installer.colors.${key}：必须是 #rrggbb`);
  }
  return { ...colors };
}

function normalizeOrb(orb, problems) {
  if (orb === null || orb === undefined) return null;
  if (!isPlainObject(orb)) {
    problems.push("installer.orb：必须是对象或 null");
    return null;
  }
  unknownKeys(orb, ORB_KEYS, "installer.orb", problems);
  for (const [key, value] of Object.entries(orb)) {
    if (!HEX_COLOR.test(String(value))) problems.push(`installer.orb.${key}：必须是 #rrggbb`);
  }
  return { ...orb };
}

function normalizeCopy(copy, problems) {
  if (copy === undefined || copy === null) return {};
  if (!isPlainObject(copy)) {
    problems.push("installer.copy：必须是对象");
    return {};
  }
  unknownKeys(copy, INSTALLER_COPY_LOCALES, "installer.copy", problems);
  const out = {};
  for (const [locale, texts] of Object.entries(copy)) {
    if (!isPlainObject(texts)) {
      problems.push(`installer.copy.${locale}：必须是对象`);
      continue;
    }
    unknownKeys(texts, INSTALLER_COPY_KEYS, `installer.copy.${locale}`, problems);
    for (const [key, value] of Object.entries(texts)) {
      if (typeof value !== "string") problems.push(`installer.copy.${locale}.${key}：必须是字符串`);
    }
    out[locale] = { ...texts };
  }
  return out;
}

function normalizeInstaller(raw, brandDir, problems) {
  const installer = has(raw, "installer") ? raw.installer : {};
  if (!isPlainObject(installer)) {
    problems.push("installer：必须是对象");
    return normalizeInstaller({}, brandDir, problems);
  }
  unknownKeys(installer, INSTALLER_KEYS, "installer", problems);
  const theme = installer.theme ?? DEFAULT_INSTALLER_THEME;
  if (!INSTALLER_THEMES.includes(theme)) {
    problems.push(`installer.theme：只能是 ${INSTALLER_THEMES.join(" / ")}`);
  }
  const logo = installer.logo ?? null;
  if (logo !== INSTALLER_LOGO_NONE) {
    checkFile(brandDir, logo, "installer.logo", problems, LOGO_EXTENSIONS);
  }
  const hero = installer.hero ?? null;
  checkFile(brandDir, hero, "installer.hero", problems, HERO_EXTENSIONS);
  const rawNsis = isPlainObject(installer.nsis) ? installer.nsis : {};
  unknownKeys(rawNsis, NSIS_IMAGE_KEYS, "installer.nsis", problems);
  const nsis = {};
  for (const key of NSIS_IMAGE_KEYS) {
    nsis[key] = rawNsis[key] ?? null;
    checkFile(brandDir, nsis[key], `installer.nsis.${key}`, problems);
  }
  return {
    theme,
    colors: normalizeColors(installer.colors, problems),
    orb: normalizeOrb(installer.orb, problems),
    logo,
    hero,
    copy: normalizeCopy(installer.copy, problems),
    nsis,
  };
}

function normalizeIdentity(raw, problems) {
  if (!has(raw, "identity")) return { ...LOCKED_IDENTITY };
  if (!isPlainObject(raw.identity)) {
    problems.push(`identity：必须是对象（${IDENTITY_LOCK_MESSAGE}）`);
    return { ...LOCKED_IDENTITY };
  }
  unknownKeys(raw.identity, Object.keys(LOCKED_IDENTITY), "identity", problems);
  for (const [key, locked] of Object.entries(LOCKED_IDENTITY)) {
    if (has(raw.identity, key) && raw.identity[key] !== locked) {
      problems.push(
        `identity.${key}：不能改（现为 ${JSON.stringify(raw.identity[key])}，` +
          `锁定值 ${JSON.stringify(locked)}）。${IDENTITY_LOCK_MESSAGE}`,
      );
    }
  }
  return { ...LOCKED_IDENTITY };
}

function normalizeUpdater(raw, isDefault, problems) {
  const mode = isPlainObject(raw.updater) ? raw.updater.mode : undefined;
  if (mode === undefined) {
    if (!isDefault) {
      problems.push(`updater.mode：非默认品牌必须显式写 ${UPDATER_MODES.join(" 或 ")}`);
    }
    return { mode: UPDATER_MODE.ENV };
  }
  if (!UPDATER_MODES.includes(mode)) {
    problems.push(`updater.mode：只能是 ${UPDATER_MODES.join(" / ")}`);
  }
  return { mode };
}

function normalizeLegalLinks(raw, problems) {
  const links = has(raw, "legalLinks") ? raw.legalLinks : {};
  if (!isPlainObject(links)) {
    problems.push("legalLinks：必须是对象");
    return Object.fromEntries(LEGAL_LINK_KEYS.map((key) => [key, ""]));
  }
  unknownKeys(links, LEGAL_LINK_KEYS, "legalLinks", problems);
  const out = {};
  for (const key of LEGAL_LINK_KEYS) {
    const value = links[key] ?? "";
    if (typeof value !== "string") problems.push(`legalLinks.${key}：必须是字符串`);
    out[key] = typeof value === "string" ? value : "";
  }
  return out;
}

/** 校验并补齐一份已解析的 brand.json；brandDir 为绝对路径。失败抛 BrandError。 */
export function normalizeBrand(raw, brandDir) {
  const problems = [];
  if (!isPlainObject(raw)) throw new BrandError([`${BRAND_FILE}：顶层必须是对象`]);
  unknownKeys(raw, TOP_LEVEL_KEYS, "brand", problems);
  if (raw.schemaVersion !== SCHEMA_VERSION) {
    problems.push(`schemaVersion：只支持 ${SCHEMA_VERSION}`);
  }
  const validId = typeof raw.id === "string" && raw.id.trim() !== "";
  if (!validId) problems.push("id：必须是非空字符串");
  const isDefault = raw.id === DEFAULT_BRAND_ID;
  const text = {};
  for (const key of DISPLAY_TEXT_KEYS) text[key] = normalizeText(raw, key, problems);
  if (text.displayName === "") problems.push("displayName：不能为空");
  const aboutLogo = raw.aboutLogo ?? null;
  checkFile(brandDir, aboutLogo, "aboutLogo", problems);
  const license = isPlainObject(raw.license) ? raw.license : {};
  const licenseFile = license.file ?? null;
  checkFile(brandDir, licenseFile, "license.file", problems);
  const poweredBy = has(raw, "poweredBy") ? raw.poweredBy : true;
  if (typeof poweredBy !== "boolean") problems.push("poweredBy：必须是 true 或 false");
  const brand = {
    schemaVersion: SCHEMA_VERSION,
    id: validId ? raw.id : "",
    ...text,
    icons: normalizeIcons(raw, brandDir, problems),
    aboutLogo,
    license: { file: licenseFile },
    legalLinks: normalizeLegalLinks(raw, problems),
    poweredBy: poweredBy === true,
    updater: normalizeUpdater(raw, isDefault, problems),
    installer: normalizeInstaller(raw, brandDir, problems),
    identity: normalizeIdentity(raw, problems),
    isDefault,
    brandDir,
  };
  if (problems.length > 0) throw new BrandError(problems);
  return brand;
}

/** 当前要用的品牌目录（绝对路径）：STABLEDGE_BRAND，不设时用 brand/default。 */
export function resolveBrandDir(env = process.env, repoRoot = REPO_ROOT) {
  const chosen = (env[ENV_BRAND] ?? "").trim();
  return path.resolve(repoRoot, chosen === "" ? DEFAULT_BRAND_DIR : chosen);
}

/** 读并校验品牌；brandDir 省略时按 STABLEDGE_BRAND 取。 */
export function loadBrand({ env = process.env, repoRoot = REPO_ROOT, brandDir } = {}) {
  const dir = brandDir ? path.resolve(repoRoot, brandDir) : resolveBrandDir(env, repoRoot);
  const file = path.join(dir, BRAND_FILE);
  if (!fs.existsSync(file)) throw new BrandError([`找不到 ${file}（${ENV_BRAND}=${dir}）`]);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new BrandError([`${file}：JSON 解析失败（${error.message}）`]);
  }
  return normalizeBrand(raw, dir);
}

const hostMatches = (host, domain) => host === domain || host.endsWith(`.${domain}`);

/**
 * 非默认品牌在 env 模式下，updater 地址不得落在我方域名：否则部署方的包会拉我方更新、被覆盖回
 * 默认品牌。返回问题列表（空 = 通过）；默认品牌和 disabled 模式不检查。
 */
export function updaterEndpointProblems(brand, env = process.env) {
  if (brand.isDefault || brand.updater.mode !== UPDATER_MODE.ENV) return [];
  const endpoint = (env[ENV_UPDATER_ENDPOINT] ?? "").trim();
  if (endpoint === "") return [];
  let host;
  try {
    host = new URL(endpoint).hostname.toLowerCase();
  } catch {
    return [`${ENV_UPDATER_ENDPOINT}：不是合法 URL（${endpoint}）`];
  }
  const hit = OFFICIAL_UPDATE_DOMAINS.find((domain) => hostMatches(host, domain));
  if (!hit) return [];
  return [
    `${ENV_UPDATER_ENDPOINT} 指向我方域名 ${hit}：非默认品牌请改用自己的更新地址，` +
      `或在 brand.json 里写 updater.mode = "${UPDATER_MODE.DISABLED}"`,
  ];
}
