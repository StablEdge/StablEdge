/**
 * 本地知识库可上传的文件类型。镜像 `python/app/kb/extract.py` 的
 * `TEXT_EXTENSIONS` / `PDF_EXTENSIONS` / `DOCX_EXTENSIONS` 与 `_KNOWN_UNSUPPORTED`，
 * 两边一致性由 `python/app/kb/test_extract.py` 守护。
 */
export const KB_UPLOAD_EXTENSIONS: readonly string[] = [
  ".txt",
  ".md",
  ".markdown",
  ".rst",
  ".log",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".env",
  ".xml",
  ".html",
  ".htm",
  ".css",
  ".py",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".c",
  ".h",
  ".cpp",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".swift",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".bat",
  ".sql",
  ".graphql",
  ".vue",
  ".svelte",
  ".tex",
  ".srt",
  ".vtt",
  ".pdf",
  ".docx",
  ".docm",
];

/** 认得出但抽不了的格式 → 转换建议（`kb.json` 的 `local.upload.convert.*`）。 */
export const KB_CONVERT_HINTS = {
  ".doc": "local.upload.convert.doc",
  ".xls": "local.upload.convert.xls",
  ".ppt": "local.upload.convert.ppt",
  ".xlsx": "local.upload.convert.xlsx",
  ".pptx": "local.upload.convert.pptx",
} as const;

export type KbUploadVerdict =
  | { kind: "ok" }
  | { kind: "convert"; ext: keyof typeof KB_CONVERT_HINTS }
  | { kind: "unsupported"; ext: string };

/** 无扩展名文件（LICENSE / Makefile）交给后端按内容嗅探，与 `extract_text` 一致。 */
export function classifyKbUpload(fileName: string): KbUploadVerdict {
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0) return { kind: "ok" };
  const ext = fileName.slice(dot).toLowerCase();
  if (KB_UPLOAD_EXTENSIONS.includes(ext)) return { kind: "ok" };
  if (ext in KB_CONVERT_HINTS)
    return { kind: "convert", ext: ext as keyof typeof KB_CONVERT_HINTS };
  return { kind: "unsupported", ext };
}
