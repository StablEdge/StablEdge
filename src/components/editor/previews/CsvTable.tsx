import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { parseCsv } from "./csvParse";

/** 预览最多渲染的行数（含表头）；超出截断并提示，避免超大表卡死渲染。 */
const MAX_PREVIEW_ROWS = 500;

/** CSV 只读表格预览。 */
export function CsvTable({ content }: { content: string }) {
  const { t } = useTranslation("editor");
  const rows = useMemo(() => parseCsv(content), [content]);
  if (rows.length === 0) return null;
  const [header, ...body] = rows;
  const shown = body.slice(0, MAX_PREVIEW_ROWS);
  const truncated = body.length - shown.length;

  return (
    <div className="sd-pane-scroll h-full overflow-auto p-3">
      <table className="border-collapse text-body">
        <thead>
          <tr>
            {header.map((cell, i) => (
              <th
                key={i}
                className="sticky top-0 border border-line-field bg-surface-tint px-2 py-1 text-left font-medium text-fg"
              >
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shown.map((r, ri) => (
            <tr key={ri} className="odd:bg-surface-table-stripe">
              {header.map((_, ci) => (
                <td
                  key={ci}
                  className="border border-line-field px-2 py-1 text-fg-secondary whitespace-pre"
                >
                  {r[ci] ?? ""}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {truncated > 0 && (
        <p className="mt-2 text-body text-fg-muted">{t("csv.truncated", { count: truncated })}</p>
      )}
    </div>
  );
}
