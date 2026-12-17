/**
 * 文件类型注册表：扩展名 → 打开方式大类、应用内能力、图标分类与特性的唯一来源。
 *
 * 编辑器分类（`classifyFileKind`）、二进制文档判定（`isBinaryDocument`）、聊天图标分类、
 * 云盘预览、工具卡图片、产物图标都从这里派生，不再各自维护扩展名集合。
 * 宿主 `security/exec_guard.rs` 的可执行清单与这里 `dangerous` 特性由一致性测试锁定。
 */

/** 设置页「打开方式」的 13 个大类。 */
export type OpenCategory =
  | "text"
  | "markdown"
  | "tableText"
  | "web"
  | "image"
  | "pdf"
  | "office"
  | "legacyDocs"
  | "media"
  | "archive"
  | "script"
  | "executable"
  | "binaryData";

/** 应用内能力：`none` 表示应用内只能显示不支持提示。 */
export type InAppKind = "text" | "image" | "pdf" | "office" | "none";

/** 聊天卡片 / 附件的图标分类。 */
export type FileVisualKind =
  | "pdf"
  | "spreadsheet"
  | "document"
  | "presentation"
  | "image"
  | "video"
  | "audio"
  | "archive"
  | "code"
  | "markdown"
  | "text"
  | "generic";

/**
 * - `modelViewable`：模型看图工具接受的位图（与 sidecar `IMAGE_FILE_EXTENSIONS` 对齐）。
 * - `webPlayable`：WebView 能直接播放的音视频（云盘预览用）。
 * - `textSource`：本身是文本（如 svg），代码编辑器可以打开。
 * - `dangerous`：系统打开会执行代码；宿主拦截，前端不提供系统打开。
 */
export type FileTrait = "modelViewable" | "webPlayable" | "textSource" | "dangerous";

export interface FileTypeSpec {
  readonly category: OpenCategory;
  readonly inApp: InAppKind;
  readonly visual?: FileVisualKind;
  readonly traits: ReadonlySet<FileTrait>;
}

interface FileTypeGroup {
  category: OpenCategory;
  inApp: InAppKind;
  visual?: FileVisualKind;
  traits?: readonly FileTrait[];
  exts: readonly string[];
}

/** 未知扩展名与无扩展名按文本处理（很多无扩展名的配置文件是文本）。 */
export const UNKNOWN_FILE_CATEGORY: OpenCategory = "text";

export const OPEN_CATEGORIES: readonly OpenCategory[] = [
  "text",
  "markdown",
  "tableText",
  "web",
  "image",
  "pdf",
  "office",
  "legacyDocs",
  "media",
  "archive",
  "script",
  "executable",
  "binaryData",
];

const GROUPS: readonly FileTypeGroup[] = [
  {
    category: "text",
    inApp: "text",
    visual: "code",
    exts: [
      "ts",
      "tsx",
      "jsx",
      "rs",
      "go",
      "java",
      "c",
      "cpp",
      "h",
      "cs",
      "rb",
      "php",
      "sql",
      "json",
      "xml",
      "yaml",
      "yml",
      "css",
      "scss",
      "less",
    ],
  },
  { category: "text", inApp: "text", visual: "code", traits: ["dangerous"], exts: ["js", "py"] },
  { category: "text", inApp: "text", traits: ["dangerous"], exts: ["pyw"] },
  { category: "text", inApp: "text", visual: "text", exts: ["txt", "log", "ini", "cfg", "conf"] },
  {
    category: "text",
    inApp: "text",
    exts: ["jsonl", "env", "hpp", "toml", "lock", "gitignore", "mjs", "cjs", "vue", "kt", "swift"],
  },
  { category: "markdown", inApp: "text", visual: "markdown", exts: ["md", "mdx"] },
  { category: "markdown", inApp: "text", exts: ["markdown"] },
  { category: "tableText", inApp: "text", visual: "spreadsheet", exts: ["csv", "tsv"] },
  { category: "web", inApp: "text", visual: "code", exts: ["html"] },
  { category: "web", inApp: "text", exts: ["htm"] },
  {
    category: "image",
    inApp: "image",
    visual: "image",
    traits: ["modelViewable"],
    exts: ["png", "jpg", "jpeg", "gif", "webp", "bmp"],
  },
  { category: "image", inApp: "image", visual: "image", exts: ["ico"] },
  { category: "image", inApp: "image", visual: "image", traits: ["textSource"], exts: ["svg"] },
  { category: "image", inApp: "image", exts: ["avif"] },
  { category: "image", inApp: "none", exts: ["tif", "tiff", "heic"] },
  { category: "pdf", inApp: "pdf", visual: "pdf", exts: ["pdf"] },
  { category: "office", inApp: "office", visual: "document", exts: ["docx"] },
  { category: "office", inApp: "office", visual: "spreadsheet", exts: ["xlsx"] },
  { category: "office", inApp: "office", visual: "presentation", exts: ["pptx"] },
  { category: "legacyDocs", inApp: "none", visual: "document", exts: ["doc", "rtf", "odt"] },
  { category: "legacyDocs", inApp: "none", visual: "spreadsheet", exts: ["xls"] },
  { category: "legacyDocs", inApp: "none", visual: "presentation", exts: ["ppt"] },
  // .key 既是 Keynote 也是 PEM 私钥：按文本登记，编辑器仍能查看。
  { category: "text", inApp: "text", visual: "presentation", exts: ["key"] },
  {
    category: "legacyDocs",
    inApp: "none",
    exts: [
      "docm",
      "dot",
      "dotx",
      "wps",
      "xlsm",
      "xlsb",
      "ods",
      "et",
      "pptm",
      "pps",
      "ppsx",
      "odp",
      "dps",
    ],
  },
  {
    category: "media",
    inApp: "none",
    visual: "video",
    traits: ["webPlayable"],
    exts: ["mp4", "mov", "webm", "m4v", "ogv"],
  },
  { category: "media", inApp: "none", visual: "video", exts: ["avi", "mkv"] },
  {
    category: "media",
    inApp: "none",
    visual: "audio",
    traits: ["webPlayable"],
    exts: ["mp3", "wav", "ogg", "flac", "aac", "m4a"],
  },
  {
    category: "archive",
    inApp: "none",
    visual: "archive",
    exts: ["zip", "rar", "7z", "tar", "gz"],
  },
  { category: "archive", inApp: "none", exts: ["tgz", "bz2", "xz"] },
  {
    category: "script",
    inApp: "text",
    visual: "code",
    traits: ["dangerous"],
    exts: ["sh", "bash"],
  },
  {
    category: "script",
    inApp: "text",
    traits: ["dangerous"],
    exts: ["zsh", "ps1", "psm1", "bat", "cmd", "vbs", "vbe", "jse", "wsf", "wsh", "command", "reg"],
  },
  {
    category: "executable",
    inApp: "none",
    traits: ["dangerous"],
    exts: [
      "exe",
      "msi",
      "msp",
      "com",
      "scr",
      "pif",
      "cpl",
      "hta",
      "jar",
      "lnk",
      "url",
      "app",
      "dll",
      "sys",
      "appx",
      "msix",
      "msixbundle",
      "appinstaller",
      "application",
      "gadget",
      "inf",
      "scf",
    ],
  },
  { category: "executable", inApp: "none", exts: ["so", "dylib"] },
  {
    category: "binaryData",
    inApp: "none",
    exts: ["bin", "wasm", "woff", "woff2", "ttf", "otf", "eot", "db", "sqlite", "npy", "npz"],
  },
];

function buildRegistry(): ReadonlyMap<string, FileTypeSpec> {
  const map = new Map<string, FileTypeSpec>();
  for (const group of GROUPS) {
    const spec: FileTypeSpec = {
      category: group.category,
      inApp: group.inApp,
      visual: group.visual,
      traits: new Set(group.traits ?? []),
    };
    for (const ext of group.exts) {
      if (map.has(ext)) throw new Error(`duplicate file type registration: ${ext}`);
      map.set(ext, spec);
    }
  }
  return map;
}

export const FILE_TYPE_REGISTRY: ReadonlyMap<string, FileTypeSpec> = buildRegistry();

/** 扩展名（小写、不含点）对应的登记项；未登记返回 `undefined`。 */
export function fileTypeOfExt(ext: string): FileTypeSpec | undefined {
  return FILE_TYPE_REGISTRY.get(ext.toLowerCase());
}

export function fileHasTrait(ext: string, trait: FileTrait): boolean {
  return fileTypeOfExt(ext)?.traits.has(trait) ?? false;
}

const PLAYABLE_VIDEO_VISUAL: FileVisualKind = "video";

function isWebPlayableVideoSpec(spec: FileTypeSpec): boolean {
  return spec.traits.has("webPlayable") && spec.visual === PLAYABLE_VIDEO_VISUAL;
}

/**
 * WebView 能直接播放的视频（`webPlayable` 且图标分类是视频；音频、avi / mkv 不算）。
 * 「视频能否应用内播放」的唯一判定，打开方式与媒体查看器都从这里取。
 */
export function isWebPlayableVideoExt(ext: string): boolean {
  const spec = fileTypeOfExt(ext);
  return spec !== undefined && isWebPlayableVideoSpec(spec);
}

/** 某扩展名的打开方式大类；未登记的归入文本。 */
export function openCategoryOfExt(ext: string): OpenCategory {
  return fileTypeOfExt(ext)?.category ?? UNKNOWN_FILE_CATEGORY;
}

/** 按条件筛出扩展名集合（派生各处旧映射用）。 */
export function extsWhere(predicate: (spec: FileTypeSpec) => boolean): ReadonlySet<string> {
  const out = new Set<string>();
  for (const [ext, spec] of FILE_TYPE_REGISTRY) if (predicate(spec)) out.add(ext);
  return out;
}

/** 网页可播的视频扩展名（另存对话框过滤器等需要列表的地方用）。 */
export const WEB_PLAYABLE_VIDEO_EXTS: ReadonlySet<string> = extsWhere(isWebPlayableVideoSpec);

/** 二进制文档：PDF、Office 与旧版文档（代码编辑器打开只会看到乱码）。 */
const BINARY_DOCUMENT_CATEGORIES: ReadonlySet<OpenCategory> = new Set([
  "pdf",
  "office",
  "legacyDocs",
]);

export function isBinaryDocumentExt(ext: string): boolean {
  const spec = fileTypeOfExt(ext);
  return spec !== undefined && BINARY_DOCUMENT_CATEGORIES.has(spec.category);
}

/** 已登记且不是文本源的类型：代码编辑器打开没有意义。 */
export function isNonTextExt(ext: string): boolean {
  const spec = fileTypeOfExt(ext);
  if (!spec) return false;
  return spec.inApp !== "text" && !spec.traits.has("textSource");
}
