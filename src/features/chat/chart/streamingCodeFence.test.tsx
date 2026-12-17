import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { isChartFence, streamingFenceView } from "./streamingCodeFence";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

describe("流式代码块判定", () => {
  it("不在流式在写块里时不接管", () => {
    expect(streamingFenceView(true, null)).toBeNull();
    expect(streamingFenceView(false, null)).toBeNull();
  });

  it("未闭合的图表围栏显示骨架，普通围栏显示正在编写", () => {
    render(<>{streamingFenceView(true, { info: "stabledge-chart", body: "{" })}</>);
    expect(screen.getByTestId("chart-skeleton")).toBeInTheDocument();
    render(<>{streamingFenceView(false, { info: "ts", body: "x" })}</>);
    expect(screen.getByText("status.writingCode")).toBeInTheDocument();
  });

  it("isChartFence 只认完整的 language-stabledge-chart", () => {
    expect(isChartFence("language-stabledge-chart")).toBe(true);
    expect(isChartFence("language-stabledge-charts")).toBe(false);
    expect(isChartFence("language-json")).toBe(false);
    expect(isChartFence(undefined)).toBe(false);
  });
});
