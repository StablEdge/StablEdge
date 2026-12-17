/**
 * 图表数据的表格出口：表格视图、CSV 导出、Markdown 表格降级（远端 / 手机 / 校验失败）。
 * 全是纯函数，与图表库无关。
 */
import type { ChartCell, ChartSpec, ChartTable } from "./chartSpec";
import { CSV_FORMULA_GUARD, CSV_FORMULA_PREFIX_RE } from "./constants";

const CSV_NEEDS_QUOTE = /[",\r\n]/;
const MD_PIPE_RE = /\|/g;
const MD_NEWLINE_RE = /\r?\n/g;

function headerOf(column: ChartSpec["columns"][number]): string {
  return column.unit ? `${column.label} (${column.unit})` : column.label;
}

export function chartSpecToTable(spec: ChartSpec): ChartTable {
  return { header: spec.columns.map(headerOf), rows: spec.rows };
}

export function cellText(cell: ChartCell): string {
  return cell === null ? "" : String(cell);
}

/** 公式注入防护：以 = + - @ 开头的文本单元格前补 `'`，负数等数值单元格不动。 */
function csvCell(cell: ChartCell): string {
  const raw = cellText(cell);
  const guarded =
    typeof cell === "string" && CSV_FORMULA_PREFIX_RE.test(raw)
      ? `${CSV_FORMULA_GUARD}${raw}`
      : raw;
  return CSV_NEEDS_QUOTE.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

export function tableToCsv(table: ChartTable): string {
  const header = table.header.map((cell) => csvCell(cell));
  return [header, ...table.rows.map((row) => row.map(csvCell))]
    .map((row) => row.join(","))
    .join("\r\n");
}

function mdCell(cell: ChartCell): string {
  return cellText(cell).replace(MD_PIPE_RE, "\\|").replace(MD_NEWLINE_RE, " ");
}

/** 二维表 → GFM 表格；`maxRows` 截断时末尾不补省略行，由调用方决定是否说明。 */
export function tableToMarkdown(table: ChartTable, maxRows = table.rows.length): string {
  const lines = [
    `| ${table.header.map(mdCell).join(" | ")} |`,
    `| ${table.header.map(() => "---").join(" | ")} |`,
    ...table.rows.slice(0, maxRows).map((row) => `| ${row.map(mdCell).join(" | ")} |`),
  ];
  return lines.join("\n");
}

/** 远端投送、手机端等不渲染图表的出口：标题（加粗）+ 单位 + Markdown 表格。 */
export function chartSpecToMarkdownTable(spec: ChartSpec): string {
  const head = [
    spec.title ? `**${mdCell(spec.title)}**` : "",
    spec.unit ? `(${mdCell(spec.unit)})` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const table = tableToMarkdown(chartSpecToTable(spec));
  return head ? `${head}\n\n${table}` : table;
}
