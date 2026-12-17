import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenFence } from "../render-window/streamingMarkdownBlocks";

const mounts: { option: Record<string, unknown>; disposed: boolean }[] = [];

// echarts 还没装进 node_modules（lockfile 由合并方更新），渲染器运行时整体 mock。
vi.mock("./echartsRuntime", () => ({
  mountChart: (_element: HTMLElement, option: Record<string, unknown>) => {
    const entry = { option, disposed: false };
    mounts.push(entry);
    return {
      setOption: vi.fn(),
      toPngDataUrl: () => "data:image/png;base64,AA",
      dispose: () => {
        entry.disposed = true;
      },
    };
  },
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

const { chatMarkdownComponents, StreamingOpenFenceContext } =
  await import("../../../components/Chat/markdownConfig");
const CodeBlock = chatMarkdownComponents.code;

const SPEC =
  '{"v":1,"type":"bar","title":"营收","columns":["季度","营收"],"rows":[["Q1",1],["Q2",2]],"x":"季度","y":"营收"}';

function renderChart(code: string, openFence: OpenFence | null = null) {
  const streamStatus = openFence ? "loading" : "done";
  return render(
    <StreamingOpenFenceContext.Provider value={openFence}>
      <CodeBlock className="language-stabledge-chart" block streamStatus={streamStatus}>
        {code}
      </CodeBlock>
    </StreamingOpenFenceContext.Provider>,
  );
}

describe("ChartBlock", () => {
  // 图表要串行经过两次动态 import 才挂载：`lazy(() => import("./ChartView"))` 和 ChartCanvas
  // effect 里的 `import("./echartsRuntime")`。模块首次加载要走 vitest 主进程解析 / 转译，
  // 并发全量下会排队，把 `waitFor` 默认 1000ms 的轮询预算吃光（T-0453：chart-card 已渲染、
  // mounts 仍为空）。这里先显式等两个懒加载模块就绪，用例里的 import() 直接命中模块缓存，
  // waitFor 只等 React 提交，不再拿模块加载耗时赌时序。
  // 必须串行 await：vitest 4.1 下对同一个被 vi.mock 的模块并发 import()，后到的那次会拿到
  // 真实模块（实测 Promise.all 两次 import 得到 mock + 真实 echarts），用例就会去初始化真 ECharts。
  beforeAll(async () => {
    await import("./echartsRuntime");
    await import("./ChartView");
  });

  beforeEach(() => {
    mounts.length = 0;
  });

  it("流式未闭合时只显示骨架占位，不解析不渲染", () => {
    const partial = '{"v":1,"type":"bar","col';
    renderChart(partial, { info: "stabledge-chart", body: partial });
    expect(screen.getByTestId("chart-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("raw-code")).toBeNull();
    expect(mounts).toHaveLength(0);
  });

  it("闭合后渲染图表：懒加载运行时并传入编译好的 option", async () => {
    renderChart(SPEC);
    await waitFor(() => expect(mounts).toHaveLength(1));
    expect(screen.getByTestId("chart-card")).toBeInTheDocument();
    expect(mounts[0].option.tooltip).toMatchObject({ renderMode: "richText" });
    expect(screen.getByRole("img", { name: "营收" })).toBeInTheDocument();
  });

  it("图 / 表切换：切到表格时释放图表实例并显示数据", async () => {
    renderChart(SPEC);
    await waitFor(() => expect(mounts).toHaveLength(1));
    fireEvent.click(screen.getByRole("radio", { name: "chart.view.table" }));
    expect(mounts[0].disposed).toBe(true);
    expect(screen.getByText("Q2")).toBeInTheDocument();
    expect(screen.queryByText("chart.exportPng")).toBeNull();
    expect(screen.getByText("chart.exportCsv")).toBeInTheDocument();
  });

  it("带脚本的 spec 被拒绝：原样显示代码块并给出提示", async () => {
    const evil =
      '{"v":1,"type":"bar","title":"<script>alert(1)</script>","columns":["a","b"],"rows":[["x",1]],"x":"a","y":"b"}';
    renderChart(evil);
    expect(await screen.findByRole("note")).toHaveTextContent("chart.error.unsafeContent");
    expect(screen.getByTestId("raw-code")).toHaveTextContent("<script>");
    expect(mounts).toHaveLength(0);
  });

  it("字段有误但数据可读时退回表格加提示", async () => {
    renderChart('{"v":1,"type":"sankey","columns":["城市","人数"],"rows":[["上海",3]]}');
    expect(await screen.findByRole("note")).toHaveTextContent("chart.error.invalidField");
    expect(screen.getByText("上海")).toBeInTheDocument();
    expect(screen.queryByTestId("raw-code")).toBeNull();
  });

  it("超限时提示改用表格或文件", async () => {
    const rows = Array.from({ length: 501 }, (_, i) => `["r${i}",${i}]`).join(",");
    renderChart(`{"v":1,"type":"bar","columns":["k","n"],"rows":[${rows}],"x":"k","y":"n"}`);
    expect(await screen.findByRole("note")).toHaveTextContent("chart.error.tooLarge");
  });

  it("普通代码块的流式指示条不受影响", () => {
    render(
      <StreamingOpenFenceContext.Provider value={{ info: "ts", body: "const a" }}>
        <CodeBlock className="language-ts" block streamStatus="loading">
          const a
        </CodeBlock>
      </StreamingOpenFenceContext.Provider>,
    );
    expect(screen.queryByTestId("chart-skeleton")).toBeNull();
    expect(screen.getByText("status.writingCode")).toBeInTheDocument();
  });
});
