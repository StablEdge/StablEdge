/**
 * 安装器渲染器的字段校验（颜色、品牌球、文字）与素材读取：标志 SVG（嵌进 #logo symbol）、
 * 主视觉 PNG / SVG（转 data URL）。
 * 报错一律带字段路径（如 `brand.installer.hero`），方便部署方定位 brand.json 里的哪一项。
 */
import fs from "node:fs";
import path from "node:path";

/** 嵌进生成物的图片上限（实现契约 §3）。 */
export const MAX_IMAGE_BYTES = 256 * 1024;
/** 标志嵌进外壳的 #logo symbol，坐标系必须和现在的燕子标志一致。 */
export const LOGO_VIEWBOX = "0 0 8 8";
const SVG_EXT = ".svg";
const PNG_EXT = ".png";
const IMAGE_MIME = Object.freeze({ [PNG_EXT]: "image/png", [SVG_EXT]: "image/svg+xml" });
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
// eslint-disable-next-line no-control-regex -- 就是要拦控制字符：显示名要进 Rust 字面量和单行文案。
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const COLOR_FIELDS = Object.freeze(["primary", "primaryHover", "darkPrimary", "darkPrimaryHover"]);
const REQUIRED_COLOR_FIELDS = Object.freeze(["primary", "primaryHover"]);
export const MODES = Object.freeze(["light", "dark"]);
/** 品牌球的五个颜色变量（installer/ui/orb.css 的 .orb）；内核底色按明暗分两项，写到 --orb-void。 */
export const ORB_VARS = Object.freeze({
  hot: "--hot",
  bright: "--bright",
  mid: "--mid",
  deep: "--deep",
  cool: "--cool",
});
export const ORB_VOID_FIELDS = Object.freeze({ voidLight: "light", voidDark: "dark" });
const ORB_FIELDS = Object.freeze([...Object.keys(ORB_VARS), ...Object.keys(ORB_VOID_FIELDS)]);
const BOM_RE = /^\uFEFF/;
const SVG_PROLOG_RE = /^(?:<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|\s)+/i;
const SVG_ROOT_RE = /^<svg\b([^>]*)>([\s\S]*)<\/svg>$/;
const SVG_OPEN_RE = /<svg\b/;
const VIEWBOX_RE = /\bviewBox\s*=\s*["']([^"']*)["']/;
const VIEWBOX_SEPARATOR_RE = /[\s,]+/;
const LINE_BREAK_RE = /\s*\n\s*/g;
/** 标志直接进 DOM：脚本、内嵌页面、事件属性、javascript: 与外部引用一律不收。 */
const SVG_UNSAFE_RE =
  /<script|<foreignObject|<iframe|\son[a-z]+\s*=|javascript:|href\s*=\s*["'](?!#)/i;

export class BrandInstallerError extends Error {
  constructor(message) {
    super(message);
    this.name = "BrandInstallerError";
  }
}

export function fail(where, message) {
  throw new BrandInstallerError(`${where}: ${message}`);
}

export function assertObject(value, where) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(where, "必须是对象");
  }
}

export function assertKnownFields(value, known, where) {
  for (const key of Object.keys(value)) {
    if (!known.includes(key)) fail(`${where}.${key}`, `不认识的字段，只支持 ${known.join(" / ")}`);
  }
}

export function assertText(value, where) {
  if (typeof value !== "string" || !value.trim() || CONTROL_RE.test(value)) {
    fail(where, "必须是非空的单行文字");
  }
  return value;
}

/** 颜色统一转小写，生成物不因大小写写法不同而漂移。 */
export function assertColor(value, where) {
  if (typeof value !== "string" || !COLOR_RE.test(value)) {
    fail(where, `颜色必须是 #rrggbb，实际为 ${JSON.stringify(value)}`);
  }
  return value.toLowerCase();
}

/** `{ primary, primaryHover, darkPrimary?, darkPrimaryHover? }`，值是 #rrggbb；null 表示跟随主题。 */
export function validateColors(colors, where) {
  if (colors === null || colors === undefined) return null;
  assertObject(colors, where);
  assertKnownFields(colors, COLOR_FIELDS, where);
  for (const field of REQUIRED_COLOR_FIELDS) {
    if (colors[field] === undefined || colors[field] === null) fail(`${where}.${field}`, "必填");
  }
  const out = {};
  for (const [field, color] of Object.entries(colors)) {
    if (color !== null) out[field] = assertColor(color, `${where}.${field}`);
  }
  return out;
}

/** `{ hot, bright, mid, deep, cool, voidLight, voidDark }`，都可省；省掉的跟随主题。 */
export function validateOrb(orb, where) {
  if (orb === null || orb === undefined) return {};
  assertObject(orb, where);
  assertKnownFields(orb, ORB_FIELDS, where);
  const out = {};
  for (const [field, color] of Object.entries(orb)) {
    if (color !== null) out[field] = assertColor(color, `${where}.${field}`);
  }
  return out;
}

function readBytes(file, where) {
  let bytes;
  try {
    bytes = fs.readFileSync(file);
  } catch (e) {
    fail(where, `读不到文件 ${file}（${e.code ?? e.message}）`);
  }
  if (bytes.length > MAX_IMAGE_BYTES) {
    fail(where, `文件 ${bytes.length} 字节，超过上限 ${MAX_IMAGE_BYTES} 字节`);
  }
  return bytes;
}

function assertSafeSvg(text, where) {
  const hit = SVG_UNSAFE_RE.exec(text);
  if (hit) fail(where, `SVG 里不能有脚本、事件属性或外部引用（${hit[0]}）`);
}

/**
 * 读标志 SVG，返回 <svg> 根元素里面的内容（压成一行），嵌进 #logo symbol。
 * 根元素的 viewBox 必须是 `0 0 8 8`。
 */
export function readLogo(file, where) {
  if (path.extname(file).toLowerCase() !== SVG_EXT) fail(where, "标志必须是 SVG 文件");
  const text = readBytes(file, where)
    .toString("utf8")
    .replace(BOM_RE, "")
    .replace(SVG_PROLOG_RE, "")
    .trim();
  const root = SVG_ROOT_RE.exec(text);
  if (!root) fail(where, "不是以单个 <svg> 为根元素的 SVG");
  const viewBox = (VIEWBOX_RE.exec(root[1])?.[1] ?? "")
    .trim()
    .split(VIEWBOX_SEPARATOR_RE)
    .join(" ");
  if (viewBox !== LOGO_VIEWBOX) {
    fail(where, `viewBox 必须是 "${LOGO_VIEWBOX}"，实际为 ${JSON.stringify(viewBox)}`);
  }
  assertSafeSvg(text, where);
  const inner = root[2].trim().replace(LINE_BREAK_RE, " ");
  if (!inner) fail(where, "SVG 没有内容");
  return inner;
}

/** 读主视觉图片（PNG 或 SVG），返回 data URL。 */
export function readHero(file, where) {
  const ext = path.extname(file).toLowerCase();
  const mime = IMAGE_MIME[ext];
  if (!mime) fail(where, `主视觉只支持 ${Object.keys(IMAGE_MIME).join(" / ")}，实际为 ${ext}`);
  const bytes = readBytes(file, where);
  if (ext === PNG_EXT && !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    fail(where, "文件内容不是 PNG");
  }
  if (ext === SVG_EXT) {
    const text = bytes.toString("utf8");
    if (!SVG_OPEN_RE.test(text)) fail(where, "文件内容不是 SVG");
    assertSafeSvg(text, where);
  }
  return `data:${mime};base64,${bytes.toString("base64")}`;
}
