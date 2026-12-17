/**
 * 工作表名规则（稿 7、10）：和 Excel 一致——1～31 个字，不能有 \ / ? * [ ] :，
 * 不能以单引号开头或结尾，不能叫 History，不能和别的表重名（不分大小写）。
 */

export const XLSX_SHEET_NAME_MAX = 31;
const BAD_CHARS = /[\\/?*[\]:]/;
const RESERVED = "history";

export type XlsxSheetNameError =
  | "empty"
  | "tooLong"
  | "badChar"
  | "quote"
  | "reserved"
  | "duplicate";

/** 不合法返回原因（前端据此出提示文案），合法返回 null。 */
export function sheetNameError(name: string, others: readonly string[]): XlsxSheetNameError | null {
  if (name.length === 0) return "empty";
  if ([...name].length > XLSX_SHEET_NAME_MAX) return "tooLong";
  if (BAD_CHARS.test(name)) return "badChar";
  if (name.startsWith("'") || name.endsWith("'")) return "quote";
  const lower = name.toLocaleLowerCase();
  if (lower === RESERVED) return "reserved";
  if (others.some((other) => other.toLocaleLowerCase() === lower)) return "duplicate";
  return null;
}

/** 新建工作表的默认名：Sheet{表数 + 1}，被占用就往后加。 */
export function nextSheetName(existing: readonly string[]): string {
  const taken = new Set(existing.map((name) => name.toLocaleLowerCase()));
  let n = existing.length + 1;
  while (taken.has(`sheet${n}`)) n += 1;
  return `Sheet${n}`;
}
