/**
 * Markdown 表格导出：从渲染后的 DOM 读单元格文本（流式中途、内联格式都已展开），
 * 复制用 TSV（粘进 Excel / 飞书表格自动分列），下载用 CSV。
 * 图片（含失败占位）按 `MARKDOWN_IMAGE_*_ATTR` 记下的原始地址写成「替代文字 (路径)」。
 */
import { MARKDOWN_IMAGE_ALT_ATTR, MARKDOWN_IMAGE_SOURCE_ATTR } from "./constants";

export type TableMatrix = string[][];

const WHITESPACE_RUN = /\s+/g;
const CSV_NEEDS_QUOTE = /[",\r\n]/;
/** data URL 动辄几十 KB，导出时不写进单元格，只留替代文字。 */
const DATA_URL = /^data:/i;

/** 图片在导出文本里的写法：有替代文字写「替代文字 (路径)」，否则只写路径。 */
export function imageExportText(source: string, alt: string): string {
  const path = DATA_URL.test(source.trim()) ? "" : source.trim();
  const label = alt.trim();
  if (label && path) return `${label} (${path})`;
  return label || path;
}

function nodeText(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (!(node instanceof Element)) return "";
  const source = node.getAttribute(MARKDOWN_IMAGE_SOURCE_ATTR);
  if (source !== null) {
    return ` ${imageExportText(source, node.getAttribute(MARKDOWN_IMAGE_ALT_ATTR) ?? "")} `;
  }
  return Array.from(node.childNodes, nodeText).join("");
}

function cellText(cell: HTMLTableCellElement): string {
  return nodeText(cell).replace(WHITESPACE_RUN, " ").trim();
}

export function readTableMatrix(table: HTMLTableElement): TableMatrix {
  return Array.from(table.rows, (row) => Array.from(row.cells, cellText));
}

export function toTsv(matrix: TableMatrix): string {
  return matrix.map((row) => row.map((cell) => cell.replace(/\t/g, " ")).join("\t")).join("\n");
}

function csvCell(cell: string): string {
  return CSV_NEEDS_QUOTE.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

export function toCsv(matrix: TableMatrix): string {
  return matrix.map((row) => row.map(csvCell).join(",")).join("\r\n");
}

/** 下载默认文件名：前缀 + 本地时间戳，避免同一对话里多张表互相覆盖。 */
export function csvFileName(prefix: string, extension: string, now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
    now.getHours(),
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${prefix}-${stamp}.${extension}`;
}
