import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key}:${JSON.stringify(options)}` : key,
  }),
}));
vi.mock("../../../i18n", () => ({
  getLocale: () => "en-US",
  formatNumber: (value: number) => String(value),
}));

import { CompactDoneCard, CompactStatusCard } from "./CompactCard";

describe("压缩状态行", () => {
  it("进行中：动词流光，条数与压缩前上下文词元在前，箭头后转圈", () => {
    render(<CompactStatusCard status="running" tokensBefore={342793} messagesBefore={128} />);

    expect(screen.getByText("compact.runningVerb").className).toContain("sd-shimmer-text");
    expect(screen.getByText(/compact\.lineMessages.*128/)).toBeTruthy();
    expect(screen.getByText("compact.contextLabel")).toBeTruthy();
    expect(screen.getByText(/compact\.lineTokens.*342793/)).toBeTruthy();
    expect(screen.getByRole("img", { name: "compact.running" })).toBeTruthy();
  });

  it("同步完成：动词不再流光，说明摘要了多少条，箭头前后是整段上下文词元", () => {
    render(
      <CompactDoneCard
        tokensBefore={68749}
        tokensAfter={41200}
        messagesCompacted={90}
        messagesBefore={128}
      />,
    );

    expect(screen.getByText("compact.doneVerb").className).not.toContain("sd-shimmer-text");
    expect(screen.getByText('compact.statsSummarized:{"count":128}')).toBeTruthy();
    expect(screen.getByText("compact.contextLabel")).toBeTruthy();
    expect(screen.getByText(/compact\.lineTokens.*68749/)).toBeTruthy();
    expect(screen.getByText(/compact\.lineTokens.*41200/)).toBeTruthy();
    expect(screen.queryByRole("img", { name: "compact.running" })).toBeNull();
  });

  it("旧记录没有压缩前条数时退回显示被压掉的条数", () => {
    render(
      <CompactDoneCard
        tokensBefore={1000}
        tokensAfter={100}
        messagesCompacted={90}
        messagesBefore={0}
      />,
    );
    expect(screen.getByText('compact.statsSummarized:{"count":90}')).toBeTruthy();
  });

  it("后台换入：动词不带条数，统计分别说明摘要与原样保留的条数", () => {
    render(
      <CompactDoneCard
        tokensBefore={59323}
        tokensAfter={46615}
        messagesCompacted={31}
        messagesBefore={0}
        background
        messagesRetained={6}
      />,
    );
    expect(screen.getByText("compact.backgroundDoneVerb")).toBeTruthy();
    expect(
      screen.getByText('compact.statsSplitRetained:{"summarized":31,"retained":6}'),
    ).toBeTruthy();
    expect(screen.queryByText(/compact\.lineMessages/)).toBeNull();
  });

  it("轮后送达与旧记录没有保留条数：退回「最近几轮原样保留」", () => {
    render(
      <CompactDoneCard
        tokensBefore={1000}
        tokensAfter={100}
        messagesCompacted={90}
        messagesBefore={0}
        background
      />,
    );
    expect(screen.getByText("compact.backgroundDoneVerb")).toBeTruthy();
    expect(screen.getByText('compact.statsSplit:{"count":90}')).toBeTruthy();
  });

  it("极旧记录什么条数都没有：只显示上下文词元", () => {
    render(
      <CompactDoneCard
        tokensBefore={1000}
        tokensAfter={100}
        messagesCompacted={0}
        messagesBefore={0}
        background
      />,
    );
    expect(screen.queryByText(/compact\.stats/)).toBeNull();
    expect(screen.getByText(/compact\.lineTokens.*1000/)).toBeTruthy();
  });

  it("失败也是一行：动词转危险色，后面是可悬停看全文的原因，不套卡片", () => {
    const { container } = render(
      <CompactStatusCard
        status="failed"
        tokensBefore={1000}
        messagesBefore={10}
        reason="ReadTimeout"
      />,
    );
    const verb = screen.getByText("compact.failed");
    expect(verb.className).toContain("text-danger");
    expect(verb.className).not.toContain("sd-shimmer-text");
    expect(screen.getByTitle("ReadTimeout")).toBeTruthy();
    expect(container.querySelector(".rounded-xl")).toBeNull();
  });

  it("流中断收尾（interrupted）：中性色「已中断」，不流光、不转圈、不用危险色", () => {
    render(
      <CompactStatusCard status="failed" tokensBefore={1000} messagesBefore={10} interrupted />,
    );
    const verb = screen.getByText("compact.interrupted");
    expect(verb.className).not.toContain("text-danger");
    expect(verb.className).not.toContain("sd-shimmer-text");
    expect(screen.queryByText("compact.failed")).toBeNull();
    expect(screen.queryByText("compact.runningVerb")).toBeNull();
    expect(screen.queryByRole("img", { name: "compact.running" })).toBeNull();
  });

  it("所在轮已结束却仍是 running（旧记录）：同样显示中性「已中断」", () => {
    render(<CompactStatusCard status="running" tokensBefore={1} messagesBefore={1} turnEnded />);
    expect(screen.getByText("compact.interrupted").className).not.toContain("text-danger");
    expect(screen.queryByText("compact.runningVerb")).toBeNull();
    expect(screen.queryByRole("img", { name: "compact.running" })).toBeNull();
  });

  it("轮次结束不影响真实失败：仍是危险色失败行", () => {
    render(<CompactStatusCard status="failed" tokensBefore={1} messagesBefore={1} turnEnded />);
    expect(screen.getByText("compact.failed").className).toContain("text-danger");
  });
});
