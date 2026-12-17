/**
 * 导出文件的默认文件名：`<标题>-<yyyyMMdd>.md`。标题里 Windows 不允许的字符与控制字符换成 `_`，
 * 去掉末尾的点和空格，避开 CON / NUL 等保留名，截到 `FILE_TITLE_MAX_CHARS` 字。
 */
import { FILE_TITLE_MAX_CHARS, MARKDOWN_EXTENSION } from "./constants";

// eslint-disable-next-line no-control-regex -- 控制字符正是要替换掉的
const INVALID_FILE_CHARS_RE = /[<>:"/\\|?*\u0000-\u001f\u007f]/g;
const TRAILING_DOTS_SPACES_RE = /[. ]+$/;
const RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i;
const RESERVED_SUFFIX = "_";

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function sanitizeFileTitle(title: string, fallback: string): string {
  let name = title.replace(INVALID_FILE_CHARS_RE, "_").replace(/\s+/g, " ").trim();
  name = Array.from(name).slice(0, FILE_TITLE_MAX_CHARS).join("");
  name = name.replace(TRAILING_DOTS_SPACES_RE, "");
  if (!name) name = fallback;
  if (RESERVED_NAME_RE.test(name)) name = `${name}${RESERVED_SUFFIX}`;
  return name;
}

export function markdownExportFileName(title: string, now: Date, fallback: string): string {
  const date = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
  return `${sanitizeFileTitle(title, fallback)}-${date}.${MARKDOWN_EXTENSION}`;
}
