import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

// FileToolCallCard 间接依赖 monaco-editor，在 jsdom 下无法解析；这里用轻量桩
// 覆盖 ToolCallBlock 的分流逻辑。
vi.mock("./FileToolCallCard", () => ({
  FileToolCallCard: (props: { toolName: string; input: string }) => (
    <div data-testid="file-tool-call-card" data-tool={props.toolName}>
      {props.input}
    </div>
  ),
}));

vi.mock("react-i18next", async () => {
  const common = (await import("../../../i18n/locales/zh-CN/common.json")).default;
  const labels: Record<string, string> = {
    ...common,
    "tool.readGroup": "勘阅",
    "tool.readGroupReads": "读取 {{count}} 个文件",
    "tool.readGroupSearches": "搜索 {{count}} 次",
    "tool.webResearchGroup": "联网调研",
    "tool.unknownFile": "未知文件",
  };
  const t = (key: string, vars?: Record<string, unknown>) =>
    (labels[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars?.[name]));
  return { useTranslation: () => ({ t }) };
});

import { ToolCallBlock } from "./ToolCallBlock";

describe("ToolCallBlock compact tools", () => {
  it("renders memory_read as a compact memory card with a scope tag", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "memory_read",
            input: '{"scope":"project"}',
            output: "project notes",
          },
        ]}
      />,
    );
    expect(screen.getByText("读取记忆")).toBeInTheDocument();
    expect(screen.getByText("memory.tier.project")).toBeInTheDocument();
  });

  it("renders memory_append even without action_name", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "memory_append",
            input: '{"note":"Use Tauri"}',
            output: "Memory saved to project scope.",
          },
        ]}
      />,
    );
    expect(screen.getByText("保存记忆")).toBeInTheDocument();
  });

  it("does not allow opening failed read targets", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "read",
            input: '{"path":"missing.py"}',
            output: "Error reading missing.py: not found",
          },
        ]}
      />,
    );
    // 失败行改为展开错误说明（不打开文件，见 ToolCallBlock.compactFailure.test.tsx）。
    const row = screen.getByRole("button", { name: /读取文件/ });
    expect(row).toHaveAttribute("aria-expanded", "false");
  });

  it("stacks compact read/grep cards vertically instead of inline", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ToolCallBlock
        calls={[
          { toolCallId: "c1", toolName: "read", input: '{"path":"a/b.py"}', output: "x" },
          { toolCallId: "c2", toolName: "grep", input: '{"pattern":"foo"}', output: "matched" },
        ]}
      />,
    );
    await user.click(screen.getByRole("button", { name: /勘阅/ }));
    const compactCards = container.querySelectorAll("[data-testid='compact-tool-call-card']");
    expect(compactCards).toHaveLength(2);
    compactCards.forEach((card) => {
      expect(card).toHaveClass("flex");
      expect(card).not.toHaveClass("inline-flex");
    });
  });

  it("groups consecutive read calls into a collapsible 勘阅 group", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ToolCallBlock
        calls={[
          { toolCallId: "c1", toolName: "read", input: '{"path":"a.py"}', output: "x" },
          { toolCallId: "c2", toolName: "read", input: '{"path":"b.py"}', output: "y" },
        ]}
      />,
    );
    expect(screen.getByText("勘阅 · 读取 2 个文件")).toBeInTheDocument();
    expect(screen.queryByText("读取文件")).not.toBeInTheDocument();
    expect(container.querySelector(".anticon-eye")).toBeNull();
    expect(container.querySelector("[data-testid='collapsible-tool-call-group']")).not.toBeNull();
    expect(container.querySelector(".lucide-check")).toBeNull();
    expect(container.querySelector(".lucide-x")).toBeNull();
    await user.click(screen.getByRole("button", { name: /勘阅/ }));
    expect(screen.queryByText("读取文件")).not.toBeInTheDocument();
    expect(screen.getByText("a.py L1-1")).toBeInTheDocument();
    expect(screen.getByText("b.py L1-1")).toBeInTheDocument();
    expect(container.querySelector(".anticon-eye")).toBeNull();
    expect(container.querySelectorAll("[data-testid='compact-tool-call-card']")).toHaveLength(2);
  });

  it("groups consecutive grep calls into a collapsible 勘阅 group counting searches", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <ToolCallBlock
        calls={[
          { toolCallId: "c1", toolName: "grep", input: '{"pattern":"foo"}', output: "x" },
          { toolCallId: "c2", toolName: "grep", input: '{"pattern":"bar"}', output: "y" },
        ]}
      />,
    );
    expect(screen.getByText("勘阅 · 搜索 2 次")).toBeInTheDocument();
    expect(screen.queryByText("grep")).not.toBeInTheDocument();
    expect(container.querySelector("[data-testid='collapsible-tool-call-group']")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: /勘阅/ }));
    expect(screen.queryByText("grep")).not.toBeInTheDocument();
    expect(screen.getByText("foo")).toBeInTheDocument();
    expect(screen.getByText("bar")).toBeInTheDocument();
    expect(container.querySelectorAll("[data-testid='compact-tool-call-card']")).toHaveLength(2);
  });

  it("hides todo_write tool calls (only the progress card represents them)", () => {
    const { container } = render(
      <ToolCallBlock
        calls={[{ toolCallId: "c1", toolName: "todo_write", input: "{}", output: "ok" }]}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders web_search compact card with query and provider", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "web_search",
            input: '{"query":"rust async"}',
            output: "provider=duckduckgo_html query='rust async' count=3\n1. A\n   https://a\n   s",
          },
        ]}
      />,
    );
    expect(screen.getByText("联网搜索")).toBeInTheDocument();
    expect(screen.getByText(/rust async/)).toBeInTheDocument();
    expect(screen.getByText(/duckduckgo_html/)).toBeInTheDocument();
  });

  it("renders fetch_page compact card with host and truncated flag", () => {
    render(
      <ToolCallBlock
        calls={[
          {
            toolCallId: "c1",
            toolName: "fetch_page",
            input: '{"url":"https://docs.example.com/guide"}',
            output: "URL: https://docs.example.com/guide\nTitle: Guide\n(truncated)\n\nbody",
          },
        ]}
      />,
    );
    expect(screen.getByText("读取网页")).toBeInTheDocument();
    expect(screen.getByText(/docs.example.com/)).toBeInTheDocument();
    expect(screen.getByText(/truncated/)).toBeInTheDocument();
  });
});
