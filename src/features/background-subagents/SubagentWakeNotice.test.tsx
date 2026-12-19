import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../components/Chat/ChatMarkdown", () => ({
  ChatMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));

import { SubagentWakeNotice } from "./SubagentWakeNotice";
import { EN_SUBAGENT_HEADER, EN_RESULTS_FOOTER } from "./wakeTextTestFixtures";

const WAKE = [
  "【后台子代理结论送达】以下是结论",
  "",
  "### researcher「排查卡死」· 完成 · 用时 11:58",
  "结论正文",
].join("\n");

describe("SubagentWakeNotice", () => {
  it("一行一个子代理，默认收起，点开显示结论", () => {
    render(<SubagentWakeNotice text={WAKE} />);
    expect(screen.getByTestId("subagent-wake-notice")).toBeTruthy();
    expect(screen.getByText("排查卡死")).toBeTruthy();
    expect(screen.queryByText("结论正文")).toBeNull();
    fireEvent.click(screen.getByTestId("notice-row-toggle"));
    expect(screen.getByText("结论正文")).toBeTruthy();
  });

  it("轮末送达不标轮中，查找锚点照常挂上", () => {
    render(<SubagentWakeNotice text={WAKE} segmentId="seg-1" />);
    expect(screen.queryByTestId("subagent-wake-midround")).toBeNull();
    expect(
      screen.getByTestId("subagent-wake-notice").getAttribute("data-conversation-find-segment"),
    ).toBe("seg-1");
  });

  it("轮中送达只在首行标「轮中送达」，失败条目仍显示失败状态", () => {
    const text = [
      EN_SUBAGENT_HEADER,
      '### researcher "查价" · failed · took 0:05\nworker_id: w2\n\n接口超时',
      '### operator "改文档" · done · took 1:00\nworker_id: w3\n\n改好了',
      EN_RESULTS_FOOTER,
    ].join("\n\n");
    render(<SubagentWakeNotice text={text} segmentId="seg-mid" midRound />);
    const notice = screen.getByTestId("subagent-wake-notice");
    expect(notice.getAttribute("data-conversation-find-segment")).toBe("seg-mid");
    expect(screen.getAllByTestId("subagent-wake-midround")).toHaveLength(1);
    expect(screen.getByTestId("subagent-wake-midround").textContent).toContain(
      "systemTurn.midRound",
    );
    expect(notice.textContent).toContain("worker.bg.status.error");
    expect(notice.textContent).toContain("查价");
  });
});

describe("SubagentWakeNotice（macOS 兜底，保护清单 §29）", () => {
  it("解析不出条目时渲染原文，不留空提示条", () => {
    const text = "【后台子代理结论送达】以下是结论\n\n无法识别的段落";
    render(<SubagentWakeNotice text={text} />);
    expect(screen.getByTestId("subagent-wake-raw").textContent).toBe(text);
  });
});
