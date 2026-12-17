/**
 * 粘贴：把剪贴板内容解析成「用户输入」矩阵，再按选区算出要写的区间（发 xlsx_set_range_values）。
 * - 有 HTML 表格（Excel / WPS / 网页 / Google 表格复制的都是）优先用它：合并格按左上角放值、其余补空；
 *   `<br>` 是格内换行；Excel 标了文本格式（mso-number-format:"\@"）的格前面补 `'`，保住 001 这类文本；
 * - 否则按 Excel 的 TSV 规则拆纯文本：`\t` 分列，`\r\n` / `\n` / `\r` 分行，末尾一个换行不算新行；
 *   以 `"` 开头的字段是带引号字段，`""` 表示一个引号，里面可以有制表符和换行；
 * - 落点：1×1 内容填满整个选区；选区正好是内容的整数倍时平铺；否则从选区左上角按内容大小贴。
 * 行列 0 基、闭区间（附录 A.0）。
 */
import { XLSX_MAX_RANGE_INPUT_CELLS, rangeCellCount, type XlsxRange } from "../data/editOps";

export const XLSX_MAX_ROWS = 1_048_576;
export const XLSX_MAX_COLS = 16_384;

const TEXT_FORMAT_RE = /mso-number-format\s*:\s*["']?\\?@/i;
const TEXT_PREFIX = "'";
const BLOCK_TAGS = new Set(["P", "DIV", "LI", "TR"]);

export function parseTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let index = 0;
  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  while (index < text.length) {
    if (field === "" && text[index] === '"') {
      index += 1;
      while (index < text.length) {
        if (text[index] === '"') {
          if (text[index + 1] === '"') {
            field += '"';
            index += 2;
            continue;
          }
          index += 1;
          break;
        }
        field += text[index];
        index += 1;
      }
      continue;
    }
    const ch = text[index]!;
    if (ch === "\t") endField();
    else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[index + 1] === "\n") index += 1;
      if (index + 1 >= text.length) {
        endRow();
        return rows;
      }
      endRow();
    } else field += ch;
    index += 1;
  }
  if (field !== "" || row.length > 0 || rows.length === 0) endRow();
  return rows;
}

function cellText(node: Node): string {
  let out = "";
  node.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      out += (child.textContent ?? "").replace(/\s+/g, " ");
    } else if (child instanceof HTMLBRElement) {
      out += "\n";
    } else if (child instanceof HTMLElement) {
      const inner = cellText(child);
      out +=
        BLOCK_TAGS.has(child.tagName) && out !== "" && !out.endsWith("\n") ? `\n${inner}` : inner;
    }
  });
  return out;
}

/** Excel 把格式写在 <style> 里的类（如 `.xl65 {mso-number-format:"\@";}`），收集文本格式的类名。 */
function textFormatClasses(doc: Document): Set<string> {
  const names = new Set<string>();
  doc.querySelectorAll("style").forEach((style) => {
    for (const match of (style.textContent ?? "").matchAll(/\.([\w-]+)\s*\{([^}]*)\}/g)) {
      if (TEXT_FORMAT_RE.test(match[2]!)) names.add(match[1]!);
    }
  });
  return names;
}

function textFormatted(cell: HTMLTableCellElement, textClasses: Set<string>): boolean {
  if (TEXT_FORMAT_RE.test(cell.getAttribute("style") ?? "") || cell.getAttribute("x:str") !== null)
    return true;
  return Array.from(cell.classList).some((name) => textClasses.has(name));
}

/** HTML 里第一个表格 → 矩阵；没有表格返回 null。 */
export function parseHtmlTable(html: string): string[][] | null {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const table = doc.querySelector("table");
  if (!table) return null;
  const textClasses = textFormatClasses(doc);
  const grid: string[][] = [];
  const taken: boolean[][] = [];
  Array.from(table.rows).forEach((tr, r) => {
    grid[r] ??= [];
    taken[r] ??= [];
    let c = 0;
    for (const cell of Array.from(tr.cells)) {
      while (taken[r]![c]) c += 1;
      const raw = cellText(cell).replace(/^ +| +$/gm, "");
      const value =
        raw !== "" && textFormatted(cell, textClasses) && !raw.startsWith(TEXT_PREFIX)
          ? TEXT_PREFIX + raw
          : raw;
      const rowSpan = Math.max(1, cell.rowSpan || 1);
      const colSpan = Math.max(1, cell.colSpan || 1);
      for (let dr = 0; dr < rowSpan; dr += 1) {
        grid[r + dr] ??= [];
        taken[r + dr] ??= [];
        for (let dc = 0; dc < colSpan; dc += 1) {
          grid[r + dr]![c + dc] = dr === 0 && dc === 0 ? value : "";
          taken[r + dr]![c + dc] = true;
        }
      }
      c += colSpan;
    }
  });
  return grid.length > 0 ? grid : null;
}

/** 补成矩形（短行补空串）。 */
export function rectangular(matrix: string[][]): string[][] {
  const width = matrix.reduce((max, row) => Math.max(max, row.length), 0);
  return matrix.map((row) => Array.from({ length: width }, (_, c) => row[c] ?? ""));
}

export function readClipboardMatrix(data: {
  html?: string | null;
  text?: string | null;
}): string[][] | null {
  const fromHtml = data.html ? parseHtmlTable(data.html) : null;
  const matrix = fromHtml ?? (data.text ? parseTsv(data.text) : null);
  if (!matrix || matrix.length === 0) return null;
  const rect = rectangular(matrix);
  return rect[0]!.length > 0 ? rect : null;
}

export type PastePlan =
  | { ok: true; range: XlsxRange; values: string[][] }
  | { ok: false; reason: "outOfBounds" | "tooLarge" };

export function planPaste(selection: XlsxRange, matrix: string[][]): PastePlan {
  const height = matrix.length;
  const width = matrix[0]?.length ?? 0;
  const selHeight = selection.r1 - selection.r0 + 1;
  const selWidth = selection.c1 - selection.c0 + 1;
  let range: XlsxRange;
  let values = matrix;
  if (height === 1 && width === 1) {
    range = selection;
  } else if (selHeight % height === 0 && selWidth % width === 0) {
    range = selection;
    if (rangeCellCount(range) > XLSX_MAX_RANGE_INPUT_CELLS)
      return { ok: false, reason: "tooLarge" };
    values = Array.from({ length: selHeight }, (_, r) =>
      Array.from({ length: selWidth }, (_, c) => matrix[r % height]![c % width]!),
    );
  } else {
    range = {
      r0: selection.r0,
      c0: selection.c0,
      r1: selection.r0 + height - 1,
      c1: selection.c0 + width - 1,
    };
  }
  if (range.r1 >= XLSX_MAX_ROWS || range.c1 >= XLSX_MAX_COLS)
    return { ok: false, reason: "outOfBounds" };
  if (rangeCellCount(range) > XLSX_MAX_RANGE_INPUT_CELLS) return { ok: false, reason: "tooLarge" };
  return { ok: true, range, values };
}
