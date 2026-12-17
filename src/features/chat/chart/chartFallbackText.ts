/**
 * 不渲染图表的出口（手机随行、远端投送）：把正文里已闭合的 ```stabledge-chart 代码块换成
 * Markdown 表格文本。只依赖校验与表格纯函数，不碰图表库，可放进首屏包。
 *
 * - 校验通过 → `chartSpecToMarkdownTable`；
 * - 校验失败但取得到 columns / rows → 退回表格；
 * - 都不行（含安全类拒绝）→ 原代码块不动，接收端按普通代码显示，不丢信息。
 * 未闭合的围栏（流式中途）原样保留：增量推送要求新正文以旧正文为前缀，闭合后再整体替换。
 */
import { chartSpecToMarkdownTable, tableToMarkdown } from "./chartTable";
import { CHART_FENCE_LANGUAGE, CHART_SURFACE_RENDERS, type ChartSurface } from "./constants";
import { parseChartSource } from "./parseChartSource";

/** 行首 0–3 空格 + 3 个以上反引号或波浪号 + 语言名。 */
const CHART_FENCE_OPEN_RE = new RegExp(`^ {0,3}(\`{3,}|~{3,})\\s*${CHART_FENCE_LANGUAGE}\\b.*$`);

function closesFence(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= marker.length && trimmed === marker[0].repeat(trimmed.length);
}

function chartAsText(source: string): string | null {
  const parsed = parseChartSource(source);
  if (parsed.ok) return chartSpecToMarkdownTable(parsed.spec);
  return parsed.fallback ? tableToMarkdown(parsed.fallback) : null;
}

/** 能力探测：接收端会画图就原样下发，否则把图表块换成表格。 */
export function chartTextForSurface(text: string, surface: ChartSurface): string {
  return CHART_SURFACE_RENDERS[surface] ? text : degradeChartFences(text);
}

/** 正文里没有图表块时原样返回（同一个字符串）。 */
export function degradeChartFences(text: string): string {
  if (!text.includes(CHART_FENCE_LANGUAGE)) return text;
  const lines = text.split("\n");
  const out: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const open = CHART_FENCE_OPEN_RE.exec(lines[index]);
    if (!open) {
      out.push(lines[index]);
      continue;
    }
    const end = lines.findIndex((line, at) => at > index && closesFence(line, open[1]));
    if (end === -1) {
      out.push(...lines.slice(index));
      break;
    }
    const replaced = chartAsText(lines.slice(index + 1, end).join("\n"));
    out.push(...(replaced === null ? lines.slice(index, end + 1) : [replaced]));
    index = end;
  }
  return out.join("\n");
}
