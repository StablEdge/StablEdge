/**
 * 网页类工具卡的跳转入口：读取网页、浏览器打开 / 导航的站点，都能点行尾 ↗ 或右键
 * 弹出同一份网址菜单；对话检索 / 阅读沿用查找 / 审阅的紧凑行，但不提供任何打开入口。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("./FileToolCallCard", () => ({ FileToolCallCard: () => null }));

vi.mock("react-i18next", async () => {
  const common = (await import("../../../i18n/locales/zh-CN/common.json")).default;
  const labels: Record<string, string> = {
    ...common,
    "tool.readGroup": "勘阅",
    "tool.webResearchGroup": "联网调研",
    "link.openInBuiltinBrowser": "内置浏览器",
    "link.openInSystemBrowser": "系统浏览器",
    "link.copyLink": "复制链接",
  };
  return { useTranslation: () => ({ t: (key: string) => labels[key] ?? key }) };
});

const openChatUrlInEditor = vi.hoisted(() => vi.fn());
vi.mock("../../../features/chat-peek/openFromChat", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../features/chat-peek/openFromChat")>()),
  openChatUrlInEditor,
}));

import { ToolCallBlock } from "./ToolCallBlock";
import { WEB_PAGE_MENU_TEST_ID } from "./WebResearchCards";
import { BROWSER_STEP_MENU_TEST_ID } from "./BrowserTrail";

const PAGE_URL = "https://react.dev/learn";

describe("ToolCallBlock 网页跳转", () => {
  it("读取网页：行尾 ↗ 打开网址菜单，选内置浏览器打开结果里的实际网址", async () => {
    const user = userEvent.setup();
    openChatUrlInEditor.mockClear();
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "f1",
            toolName: "fetch_page",
            input: JSON.stringify({ url: "https://react.dev" }),
            output: `URL: ${PAGE_URL}\n# Learn`,
          },
        ]}
      />,
    );

    await user.click(screen.getByTestId(WEB_PAGE_MENU_TEST_ID));
    await user.click(await screen.findByRole("button", { name: "内置浏览器" }));
    expect(openChatUrlInEditor).toHaveBeenCalledWith(PAGE_URL);
  });

  it("读取网页：右键在指针处弹出同一份菜单", async () => {
    render(
      <ToolCallBlock
        calls={[
          { toolCallId: "f1", toolName: "fetch_page", input: JSON.stringify({ url: PAGE_URL }) },
        ]}
      />,
    );

    fireEvent.contextMenu(screen.getByTestId("compact-tool-call-card"));
    const menu = await screen.findByTestId(`${WEB_PAGE_MENU_TEST_ID}-context`);
    expect(menu).toHaveTextContent("系统浏览器");
    expect(menu).toHaveTextContent("复制链接");
  });

  it("浏览器打开 / 导航步骤带 ↗ 与右键，点击类步骤不带", async () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "b1",
            toolName: "browser",
            input: JSON.stringify({ action: "open", url: PAGE_URL }),
            output: "ok",
          },
          {
            toolCallId: "b2",
            toolName: "browser",
            input: JSON.stringify({ action: "click", selector: "#go" }),
            output: "ok",
          },
        ]}
      />,
    );

    expect(screen.getAllByTestId(BROWSER_STEP_MENU_TEST_ID)).toHaveLength(1);
    const [openStep, clickStep] = screen.getAllByTestId("browser-trail-step");
    fireEvent.contextMenu(clickStep.querySelector("button")!);
    expect(screen.queryByTestId(`${BROWSER_STEP_MENU_TEST_ID}-context`)).not.toBeInTheDocument();
    fireEvent.contextMenu(openStep.querySelector("button")!);
    expect(await screen.findByTestId(`${BROWSER_STEP_MENU_TEST_ID}-context`)).toBeInTheDocument();
  });
});

describe("ToolCallBlock 对话检索 / 阅读", () => {
  it("检索与阅读渲染为紧凑行，显示检索词与对话标题", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "conversation",
            input: JSON.stringify({ action: "search", query: "置顶" }),
            output: "[]",
          },
          {
            toolCallId: "c2",
            toolName: "conversation",
            input: JSON.stringify({ action: "get", thread_id: "thread-1" }),
            output: JSON.stringify({ title: "侧栏对齐", segments: [] }),
          },
        ]}
      />,
    );

    const rows = screen.getAllByTestId("compact-tool-call-card");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("搜索对话");
    expect(rows[0]).toHaveTextContent("置顶");
    expect(rows[1]).toHaveTextContent("读取对话");
    expect(rows[1]).toHaveTextContent("侧栏对齐");
  });

  it("没有点击打开，也不接管右键", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c2",
            toolName: "conversation",
            input: JSON.stringify({ action: "get", thread_id: "thread-1" }),
            output: "{}",
          },
        ]}
      />,
    );

    const row = screen.getByTestId("compact-tool-call-card");
    expect(row).toBeDisabled();
    expect(row).toHaveTextContent("thread-1");
    // 未被 preventDefault：右键仍交给外层（系统 / 对话区）处理。
    expect(fireEvent.contextMenu(row)).toBe(true);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
