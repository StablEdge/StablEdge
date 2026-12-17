/**
 * 图表数据的表格视图（「表」页签与校验失败时的退回表格）。
 * 表格本体、单元格都复用正文 Markdown 表格的样式与组件，两处长得一样：数值列也和
 * Markdown 表格的默认对齐一致，不单独靠右。
 */
import { MarkdownTableCell, MarkdownTableHeaderCell } from "../markdown-table/MarkdownTable";
import { TABLE_CLASS, TABLE_SCROLL_CLASS } from "../markdown-table/tableClasses";
import type { ChartTable } from "./chartSpec";
import { cellText } from "./chartTable";

export function ChartTableView({ table }: { table: ChartTable }) {
  return (
    <div className={TABLE_SCROLL_CLASS}>
      <table className={TABLE_CLASS}>
        <thead>
          <tr>
            {table.header.map((name, index) => (
              <MarkdownTableHeaderCell key={index}>{name}</MarkdownTableHeaderCell>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, index) => (
                <MarkdownTableCell key={index}>{cellText(cell)}</MarkdownTableCell>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
