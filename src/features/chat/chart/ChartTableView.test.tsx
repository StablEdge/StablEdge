/**
 * 图表「表」视图与正文 Markdown 表格样式一致的回归。
 *
 * 根因：```stabledge-chart 围栏原本被 x-markdown 套在 `<pre>` 里，`<pre>` 带等宽字体，
 * `.x-markdown pre td / th` 又清掉了单元格内边距、分隔线和对齐。jsdom 不算浏览器默认
 * 样式，这里用「不在 <pre> 里、表格带共享样式类」来守住。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { XMarkdown } from "@ant-design/x-markdown";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { TABLE_CLASS } from "../markdown-table/tableClasses";
import { wrapsChartFence } from "./streamingCodeFence";

// 渲染器运行时整体 mock，用例不初始化真 ECharts。
vi.mock("./echartsRuntime", () => ({
  mountChart: () => ({
    setOption: vi.fn(),
    toPngDataUrl: () => "data:image/png;base64,AA",
    dispose: vi.fn(),
  }),
}));
vi.mock("@ant-design/x", () => ({
  CodeHighlighter: ({ children }: { children: string }) => (
    <pre data-testid="raw-code">{children}</pre>
  ),
  Think: () => null,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

const { markdownComponents, markdownDomPurifyConfig } =
  await import("../../../components/Chat/markdownConfig");

const SPEC =
  '{"v":1,"type":"bar","columns":["季度","营收"],"rows":[["Q1",120],["Q2",138]],"x":"季度","y":"营收"}';
const CONTENT = ["```stabledge-chart", SPEC, "```", "", "```ts", "const a = 1;", "```", ""].join(
  "\n",
);
const CARD_WAIT_MS = 5000;
const TABLE_TAB = "chart.view.table";

function renderContent() {
  return render(
    <XMarkdown
      content={CONTENT}
      components={markdownComponents}
      dompurifyConfig={markdownDomPurifyConfig}
    />,
  );
}

async function openTableView(): Promise<HTMLTableElement> {
  const card = await screen.findByTestId("chart-card", undefined, { timeout: CARD_WAIT_MS });
  fireEvent.click(screen.getByRole("radio", { name: TABLE_TAB }));
  const table = card.querySelector("table");
  if (!table) throw new Error("表视图没有渲染出表格");
  return table;
}

describe("图表表视图与 Markdown 表格样式一致", () => {
  // 两级懒加载先串行就绪，用例里不拿模块加载耗时赌时序（同 ChartBlock.test）。
  beforeAll(async () => {
    await import("./echartsRuntime");
    await import("./ChartView");
  });

  it("图表块不套 <pre>，普通代码块照旧在 <pre> 里", async () => {
    renderContent();
    const card = await screen.findByTestId("chart-card", undefined, { timeout: CARD_WAIT_MS });
    expect(card.closest("pre")).toBeNull();
    expect(screen.getByTestId("raw-code").parentElement?.tagName).toBe("PRE");
  });

  it("表视图带共享表格样式类，不继承等宽字体", async () => {
    renderContent();
    const table = await openTableView();
    for (const token of TABLE_CLASS.split(" ")) expect(table).toHaveClass(token);
    expect(table.closest("pre")).toBeNull();
    expect(table.closest(".font-mono")).toBeNull();
  });

  it("单元格和 Markdown 表格的 th / td 一模一样，数值列也不单独靠右", async () => {
    renderContent();
    const table = await openTableView();
    const [labelHead, valueHead] = Array.from(table.querySelectorAll("th"));
    expect(valueHead.className).toBe(labelHead.className);
    expect(valueHead).not.toHaveAttribute("align");
    const [labelCell, valueCell] = Array.from(table.querySelectorAll("tbody td"));
    expect(labelCell).toHaveClass("px-3", "py-2", "border-b");
    expect(valueCell.className).toBe(labelCell.className);
    expect(valueCell).not.toHaveAttribute("align");
  });
});

describe("wrapsChartFence", () => {
  const preWith = (className: string) => ({
    children: [{ type: "tag", name: "code", attribs: { class: className } }],
  });

  it("只认 <code> 子节点标着图表语言的 <pre>", () => {
    expect(wrapsChartFence(preWith("language-stabledge-chart"))).toBe(true);
    expect(wrapsChartFence(preWith("language-ts"))).toBe(false);
    expect(wrapsChartFence({ children: [{ name: "span", attribs: {} }] })).toBe(false);
    expect(wrapsChartFence(null)).toBe(false);
    expect(wrapsChartFence({})).toBe(false);
  });
});
