/**
 * 扩展名 → Monaco language id 的集中映射（映射集中文件）。
 *
 * 仅声明映射与解析函数，无业务逻辑。新增语言在此追加一行即可，避免在组件内
 * 散落 switch。未命中扩展名回落到 `"plaintext"`（Monaco 内置，纯文本高亮）。
 */

/** 文件名特例（无扩展名 / 复合名）→ language id。 */
const FILENAME_TO_LANGUAGE: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  ".gitignore": "plaintext",
  ".env": "plaintext",
};

/** 扩展名（小写，不含点）→ Monaco language id。 */
const EXT_TO_LANGUAGE: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  json5: "json",
  py: "python",
  pyi: "python",
  rs: "rust",
  go: "go",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  rb: "ruby",
  swift: "swift",
  scala: "scala",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  ps1: "powershell",
  bat: "bat",
  cmd: "bat",
  sql: "sql",
  html: "html",
  htm: "html",
  xml: "xml",
  svg: "xml",
  css: "css",
  scss: "scss",
  less: "less",
  md: "markdown",
  markdown: "markdown",
  mdx: "markdown",
  yaml: "yaml",
  yml: "yaml",
  toml: "ini",
  ini: "ini",
  cfg: "ini",
  conf: "ini",
  csv: "plaintext",
  tsv: "plaintext",
  txt: "plaintext",
  log: "plaintext",
  dockerfile: "dockerfile",
  graphql: "graphql",
  gql: "graphql",
  lua: "lua",
  r: "r",
  dart: "dart",
  vue: "html",
};

/** 默认语言（纯文本）。 */
export const DEFAULT_LANGUAGE = "plaintext";

function lastSegment(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return (parts[parts.length - 1] ?? path).toLowerCase();
}

/** 由文件路径解析 Monaco language id。 */
export function languageForPath(path: string): string {
  const name = lastSegment(path);
  if (name in FILENAME_TO_LANGUAGE) return FILENAME_TO_LANGUAGE[name];
  const dot = name.lastIndexOf(".");
  if (dot < 0) return DEFAULT_LANGUAGE;
  const ext = name.slice(dot + 1);
  return EXT_TO_LANGUAGE[ext] ?? DEFAULT_LANGUAGE;
}
