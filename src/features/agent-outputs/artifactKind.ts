/**
 * 产物类型表（产物卡方案 C，见 0.4.6 设计稿说明 §2）：扩展名 → 类型、预览底色、主操作、副信息规则。
 *
 * 只列记录本身或 `fs_read_text`（≤ 256 KB）拿得到的信息：图片写扩展名，html 写 `<title>`，
 * md 写行数，代码写语言名和行数；xlsx / docx / pdf 只写大小（页数、表数要新增宿主命令，不做）。
 * 图标仍由 `ArtifactFileIcon` 按扩展名给，这里不重复一份。
 */
import { formatBytes } from "../../shared/format/bytes";
import { fileExtension, isPluginPackage } from "./artifactRows";
import { ARTIFACT_IMAGE_EXTENSIONS } from "./constants";
import type { ArtifactItem } from "./types";

export const ARTIFACT_KIND = {
  IMAGE: "image",
  HTML: "html",
  MARKDOWN: "markdown",
  CODE: "code",
  TEXT: "text",
  OFFICE: "office",
  PDF: "pdf",
  PLUGIN: "plugin",
  OTHER: "other",
} as const;
export type ArtifactKind = (typeof ARTIFACT_KIND)[keyof typeof ARTIFACT_KIND];

/** 主操作：图片进媒体查看器，html 在 StablEdge 浏览器里预览，其余按「打开方式」设置打开。 */
export const ARTIFACT_PRIMARY = {
  VIEW_IMAGE: "viewImage",
  PREVIEW: "preview",
  OPEN: "open",
} as const;
export type ArtifactPrimary = (typeof ARTIFACT_PRIMARY)[keyof typeof ARTIFACT_PRIMARY];

/** 主操作按钮文案（artifacts 命名空间的键）。 */
export const ARTIFACT_PRIMARY_LABEL_KEY: Record<ArtifactPrimary, string> = {
  viewImage: "card.view",
  preview: "card.preview",
  open: "card.open",
};

/** 只读这么大以内的文本取行数、`<title>`、前几行；再大就只显示大小。 */
export const ARTIFACT_TEXT_META_MAX_BYTES = 256 * 1024;

export interface ArtifactKindSpec {
  kind: ArtifactKind;
  /** 小写扩展名，没有时为空串。 */
  ext: string;
  primary: ArtifactPrimary;
  /** 要不要读文本：html 取 `<title>`，md / 代码 / 纯文本取行数和前几行。 */
  readsText: boolean;
  /** 代码的语言名（按扩展名）；其余类型为空。 */
  language?: string;
  /** 缩略图条里非图片预览面的类型色底（只用主题 token）。 */
  tintClass: string;
}

const CODE_LANGUAGES: Readonly<Record<string, string>> = {
  py: "Python",
  ts: "TypeScript",
  tsx: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  json: "JSON",
  xml: "XML",
  css: "CSS",
  scss: "SCSS",
  rs: "Rust",
  go: "Go",
  java: "Java",
  kt: "Kotlin",
  c: "C",
  h: "C",
  cpp: "C++",
  cs: "C#",
  sh: "Shell",
  ps1: "PowerShell",
  sql: "SQL",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
};

const MARKDOWN_EXTENSIONS = new Set(["md", "markdown"]);
const HTML_EXTENSIONS = new Set(["html", "htm"]);
const TEXT_EXTENSIONS = new Set(["txt", "log"]);
const OFFICE_TINTS: Readonly<Record<string, string>> = {
  xlsx: "bg-success-soft",
  xls: "bg-success-soft",
  csv: "bg-success-soft",
  docx: "bg-info-soft",
  doc: "bg-info-soft",
  pptx: "bg-warning-soft",
  ppt: "bg-warning-soft",
};

const PLAIN_TINT = "bg-surface-elevated";

function spec(
  kind: ArtifactKind,
  ext: string,
  primary: ArtifactPrimary,
  tintClass: string,
  extra: Partial<ArtifactKindSpec> = {},
): ArtifactKindSpec {
  return { kind, ext, primary, readsText: false, tintClass, ...extra };
}

export function artifactKindOf(fileName: string): ArtifactKindSpec {
  const ext = fileName.includes(".") ? fileExtension(fileName) : "";
  const { IMAGE, HTML, MARKDOWN, CODE, TEXT, OFFICE, PDF, PLUGIN, OTHER } = ARTIFACT_KIND;
  const { VIEW_IMAGE, PREVIEW, OPEN } = ARTIFACT_PRIMARY;
  if (isPluginPackage(fileName)) return spec(PLUGIN, ext, OPEN, "bg-brand-soft");
  if (ARTIFACT_IMAGE_EXTENSIONS.has(ext)) return spec(IMAGE, ext, VIEW_IMAGE, "bg-info-soft");
  if (HTML_EXTENSIONS.has(ext))
    return spec(HTML, ext, PREVIEW, "bg-info-soft", { readsText: true });
  if (MARKDOWN_EXTENSIONS.has(ext))
    return spec(MARKDOWN, ext, OPEN, PLAIN_TINT, { readsText: true });
  const language = CODE_LANGUAGES[ext];
  if (language) return spec(CODE, ext, OPEN, PLAIN_TINT, { readsText: true, language });
  if (TEXT_EXTENSIONS.has(ext)) return spec(TEXT, ext, OPEN, PLAIN_TINT, { readsText: true });
  const officeTint = OFFICE_TINTS[ext];
  if (officeTint) return spec(OFFICE, ext, OPEN, officeTint);
  if (ext === "pdf") return spec(PDF, ext, OPEN, "bg-danger-soft");
  return spec(OTHER, ext, OPEN, PLAIN_TINT);
}

/** 文本类产物读得到的信息：行数、`<title>`、前几行（预览面）。 */
export interface ArtifactTextMeta {
  lines: number;
  title?: string;
  head: string[];
}

export interface ArtifactMetaOptions {
  /** 写不写扩展名（只对图片）；缩略图条里有图就够认，单张大卡写上。 */
  withType?: boolean;
  /** 写不写 `<title>`（只对 html）；缩略图条的预览面已经显示 title，副信息里不再重复。 */
  withTitle?: boolean;
  linesLabel: (lines: number) => string;
}

/** 副信息各段（调用方用「 · 」连起来），只放确实拿得到的。 */
export function artifactMetaParts(
  item: Pick<ArtifactItem, "fileSize">,
  kindSpec: ArtifactKindSpec,
  text: ArtifactTextMeta | null,
  { withType = true, withTitle = true, linesLabel }: ArtifactMetaOptions,
): string[] {
  const parts: string[] = [];
  const { kind } = kindSpec;
  if (kind === ARTIFACT_KIND.IMAGE && withType && kindSpec.ext) {
    parts.push(kindSpec.ext.toUpperCase());
  }
  if (kind === ARTIFACT_KIND.HTML && withTitle && text?.title) parts.push(text.title);
  if (kind === ARTIFACT_KIND.CODE && kindSpec.language) parts.push(kindSpec.language);
  const countsLines =
    kind === ARTIFACT_KIND.MARKDOWN || kind === ARTIFACT_KIND.CODE || kind === ARTIFACT_KIND.TEXT;
  if (countsLines && text && text.lines > 0) parts.push(linesLabel(text.lines));
  if (item.fileSize > 0) parts.push(formatBytes(item.fileSize));
  return parts;
}

const HEAD_LINES = 4;
const HEAD_LINE_MAX_CHARS = 160;
const TITLE_RE = /<title[^>]*>([\s\S]*?)<\/title>/i;
const ENTITY_MAP: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

function decodeBasicEntities(value: string): string {
  return value.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITY_MAP[entity] ?? entity);
}

/** 从文本里取行数、`<title>`、前 4 行（跳过开头空行，每行截断）。纯函数，便于单测。 */
export function parseArtifactText(text: string): ArtifactTextMeta {
  const normalized = text.replace(/\r\n?/g, "\n");
  const body = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  const all = body.length === 0 ? [] : body.split("\n");
  const firstContent = all.findIndex((line) => line.trim() !== "");
  const head =
    firstContent < 0
      ? []
      : all
          .slice(firstContent, firstContent + HEAD_LINES)
          .map((line) => line.replace(/\s+$/, "").slice(0, HEAD_LINE_MAX_CHARS));
  const rawTitle = TITLE_RE.exec(normalized)?.[1];
  const title = rawTitle ? decodeBasicEntities(rawTitle.replace(/\s+/g, " ").trim()) : "";
  return { lines: all.length, head, ...(title ? { title } : {}) };
}
