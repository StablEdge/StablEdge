// 一次性脚本：从 Material Icon Theme (MIT) 拉取「文件工作区」所需图标。
//
// 数据源：material-icon-theme 的官方清单 dist/material-icons.json，里面有权威的
//   fileExtensions[ext] -> iconName 与 iconDefinitions[iconName].iconPath。
// 据此把 docs/icons/files icon.txt 覆盖的扩展名解析为图标名，只下载用到的 SVG，
// 并生成扩展名 -> 图标名 的映射文件供 FileTreeNode 使用。
//
// 运行：
//   node scripts/fetch-file-icons.mjs --dry   # 仅打印解析结果与缺失项
//   node scripts/fetch-file-icons.mjs         # 下载 SVG + 写映射文件
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_ICON_DIR = join(__dirname, "..", "src", "assets", "file-icons");
const OUT_MAP_FILE = join(
  __dirname,
  "..",
  "src",
  "components",
  "fileIcons",
  "fileIcons.generated.ts",
);
const CDN = "https://cdn.jsdelivr.net/npm/material-icon-theme";
const MANIFEST_URL = `${CDN}/dist/material-icons.json`;

const DRY = process.argv.includes("--dry");

// 待覆盖的扩展名（来自 docs/icons/files icon.txt 的并集，不含点）。
const EXTS = [
  // 办公
  "doc",
  "docx",
  "dot",
  "dotx",
  "docm",
  "rtf",
  "xls",
  "xlsx",
  "xlsm",
  "xlsb",
  "xltx",
  "csv",
  "tsv",
  "ppt",
  "pptx",
  "pps",
  "ppsx",
  "pptm",
  "pdf",
  "txt",
  "text",
  "log",
  "md",
  "markdown",
  "mdx",
  "odt",
  "ods",
  "odp",
  "odg",
  "vsd",
  "vsdx",
  "vssx",
  "one",
  "onetoc2",
  "epub",
  "mobi",
  "azw3",
  "pages",
  "numbers",
  "key",
  // 图像/设计
  "png",
  "jpg",
  "jpeg",
  "gif",
  "bmp",
  "webp",
  "avif",
  "jfif",
  "tga",
  "tiff",
  "tif",
  "ico",
  "icns",
  "heic",
  "heif",
  "svg",
  "psd",
  "psb",
  "ai",
  "indd",
  "fig",
  "sketch",
  "xd",
  "eps",
  "raw",
  "cr2",
  "cr3",
  "nef",
  "arw",
  "dng",
  "orf",
  "rw2",
  // 代码-前端
  "html",
  "htm",
  "css",
  "scss",
  "sass",
  "less",
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "mts",
  "cts",
  "tsx",
  "vue",
  "svelte",
  "astro",
  // 代码-语言
  "py",
  "pyi",
  "pyw",
  "ipynb",
  "rs",
  "go",
  "java",
  "class",
  "jar",
  "kt",
  "kts",
  "scala",
  "c",
  "h",
  "cpp",
  "cc",
  "cxx",
  "hpp",
  "hh",
  "hxx",
  "cs",
  "fs",
  "fsx",
  "php",
  "rb",
  "swift",
  "m",
  "mm",
  "dart",
  "lua",
  "r",
  "pl",
  "pm",
  "hs",
  "ex",
  "exs",
  "erl",
  "clj",
  "cljs",
  "edn",
  "groovy",
  "gradle",
  "sol",
  "asm",
  "s",
  "wasm",
  "wat",
  // 代码-脚本
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "psm1",
  "psd1",
  "bat",
  "cmd",
  // 代码-数据/配置
  "json",
  "json5",
  "jsonc",
  "yaml",
  "yml",
  "toml",
  "xml",
  "xsd",
  "xsl",
  "ini",
  "cfg",
  "conf",
  "env",
  "sql",
  "db",
  "sqlite",
  "sqlite3",
  "graphql",
  "gql",
  "proto",
  // 压缩包 / 安装包 / 音视频 / 字体
  "zip",
  "rar",
  "7z",
  "tar",
  "gz",
  "tgz",
  "bz2",
  "xz",
  "mp3",
  "wav",
  "flac",
  "m4a",
  "aac",
  "ogg",
  "mp4",
  "mov",
  "mkv",
  "avi",
  "webm",
  "exe",
  "msi",
  "apk",
  "dmg",
  "deb",
  "rpm",
  "dll",
  "so",
  "dylib",
  "ttf",
  "otf",
  "woff",
  "woff2",
];

// 个别项在清单里以「文件名」而非扩展名注册，给出别名（扩展名 -> 实际文件名键）。
const FILENAME_ALIASES = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  mk: "makefile",
  cmake: "CMakeLists.txt",
  gitignore: ".gitignore",
  gitattributes: ".gitattributes",
  gitmodules: ".gitmodules",
};
const EXTRA_EXTS = Object.keys(FILENAME_ALIASES);

// Material Icon Theme 无专用图标的扩展名 -> 同族已有图标（避免回退到无意义默认）。
// 目标图标均已被其他扩展名引用，不会新增下载。
const FALLBACK_ALIASES = {
  dotx: "word",
  docm: "word",
  pages: "word",
  xlsb: "table",
  xltx: "table",
  numbers: "table",
  text: "document",
  odg: "image",
  vsd: "document",
  vsdx: "document",
  vssx: "document",
  one: "document",
  onetoc2: "document",
  indd: "document",
  xd: "image",
  mobi: "epub",
  azw3: "epub",
  dylib: "dll",
};

async function main() {
  const res = await fetch(MANIFEST_URL);
  if (!res.ok) throw new Error(`拉取清单失败: ${res.status} ${MANIFEST_URL}`);
  const manifest = await res.json();
  const byExt = manifest.fileExtensions ?? {};
  const byName = manifest.fileNames ?? {};
  const defs = manifest.iconDefinitions ?? {};
  const DEFAULT_FILE_ICON = manifest.file ?? "file";
  const FOLDER_ICON = manifest.folder ?? "folder";
  const FOLDER_OPEN_ICON = manifest.folderExpanded ?? "folder-open";

  const extToIcon = {};
  const missing = [];

  const resolve = (ext) => {
    if (byExt[ext]) return byExt[ext];
    const alias = FILENAME_ALIASES[ext];
    if (alias && byName[alias]) return byName[alias];
    if (byName[ext]) return byName[ext];
    if (byName[`.${ext}`]) return byName[`.${ext}`];
    if (FALLBACK_ALIASES[ext]) return FALLBACK_ALIASES[ext];
    return null;
  };

  for (const ext of [...EXTS, ...EXTRA_EXTS]) {
    const icon = resolve(ext);
    if (icon) extToIcon[ext] = icon;
    else missing.push(ext);
  }

  // 文件树兜底图标：未知文件用默认 file，目录用 folder / folder-open。
  const baseIcons = [DEFAULT_FILE_ICON, FOLDER_ICON, FOLDER_OPEN_ICON];
  const icons = [...new Set([...Object.values(extToIcon), ...baseIcons])].sort();

  console.log(`解析扩展名 ${Object.keys(extToIcon).length} 个 -> 去重图标 ${icons.length} 种`);
  console.log(`默认文件图标: ${DEFAULT_FILE_ICON}`);
  if (missing.length) console.log(`未解析（将回退默认图标）: ${missing.join(", ")}`);
  console.log(`图标清单: ${icons.join(", ")}`);

  if (DRY) {
    console.log("\n[dry-run] 未下载、未写文件。去掉 --dry 执行实际拉取。");
    return;
  }

  mkdirSync(OUT_ICON_DIR, { recursive: true });
  let ok = 0;
  let skipped = 0;
  for (const icon of icons) {
    const dest = join(OUT_ICON_DIR, `${icon}.svg`);
    if (existsSync(dest)) {
      skipped++;
      continue;
    }
    const def = defs[icon];
    const path = def?.iconPath?.replace(/^\.\/\.\.\//, "") ?? `icons/${icon}.svg`;
    const url = `${CDN}/${path}`;
    const r = await fetch(url);
    if (!r.ok) {
      console.warn(`下载失败 ${icon}: ${r.status} ${url}`);
      continue;
    }
    writeFileSync(dest, await r.text(), "utf8");
    ok++;
  }
  console.log(
    `下载 ${ok} 个、跳过已存在 ${skipped} 个，共 ${icons.length} 个 SVG -> src/assets/file-icons/`,
  );

  writeMap(extToIcon, icons, DEFAULT_FILE_ICON, FOLDER_ICON, FOLDER_OPEN_ICON);
}

function writeMap(extToIcon, icons, defaultIcon, folderIcon, folderOpenIcon) {
  // 与历史输出保持一致：合法标识符的键不加引号，只有 `7z` 这类才加。
  const keyLiteral = (ext) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(ext) ? ext : JSON.stringify(ext));
  const entries = Object.entries(extToIcon)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([ext, icon]) => `  ${keyLiteral(ext)}: ${JSON.stringify(icon)},`)
    .join("\n");
  const nameLines = icons.map((name) => `  ${JSON.stringify(name)},`).join("\n");
  const out =
    `// 由 scripts/fetch-file-icons.mjs 生成，请勿手改。\n` +
    `// 来源：Material Icon Theme (MIT) dist/material-icons.json。\n` +
    `// 扩展名（小写，不含点）-> 图标基名（对应 src/assets/file-icons/<name>.svg）。\n\n` +
    `export const DEFAULT_FILE_ICON = ${JSON.stringify(defaultIcon)};\n` +
    `export const FOLDER_ICON = ${JSON.stringify(folderIcon)};\n` +
    `export const FOLDER_OPEN_ICON = ${JSON.stringify(folderOpenIcon)};\n\n` +
    `export const EXT_TO_ICON: Record<string, string> = {\n${entries}\n};\n\n` +
    `/** 已下载的全部图标基名。 */\n` +
    `export const FILE_ICON_NAMES = [\n${nameLines}\n] as const;\n`;
  writeFileSync(OUT_MAP_FILE, out, "utf8");
  console.log(`已写映射: ${OUT_MAP_FILE}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
