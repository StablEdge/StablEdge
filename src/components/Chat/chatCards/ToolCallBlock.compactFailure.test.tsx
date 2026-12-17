import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";

const openChatFile = vi.hoisted(() => vi.fn());

// FileToolCallCard 间接依赖 monaco-editor，在 jsdom 下无法解析；这里用轻量桩。
vi.mock("./FileToolCallCard", () => ({
  FileToolCallCard: () => <div data-testid="file-tool-call-card" />,
}));

vi.mock("../../../features/chat-peek/openFromChat", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../features/chat-peek/openFromChat")>()),
  openChatFile,
}));

import { ToolCallBlock } from "./ToolCallBlock";

const STRUCTURED_ERROR = '{"error": {"code": "E_ARG", "message": "缺少参数 memory_id"}}';

function renderCall(toolName: string, input: string, output: string) {
  return render(<ToolCallBlock calls={[{ toolCallId: "c1", toolName, input, output }]} />);
}

describe("ToolCallBlock compact row failures", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("expands a failed memory get to show the human-readable error", async () => {
    const user = userEvent.setup();
    renderCall("memory", '{"action":"get","memory_id":"deadbeef"}', "Memory entry not found.");
    const row = screen.getByTestId("compact-tool-call-card");
    expect(row).toBeEnabled();
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(row).toHaveAttribute("title", "没有找到这条记忆");
    expect(row).toHaveTextContent("失败");
    await user.click(row);
    expect(row).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("没有找到这条记忆")).toBeInTheDocument();
  });

  it("shows only the message of a structured error, never the raw JSON", async () => {
    const user = userEvent.setup();
    const { container } = renderCall("memory", '{"action":"get"}', STRUCTURED_ERROR);
    const row = screen.getByTestId("compact-tool-call-card");
    await user.click(row);
    expect(screen.getByText("缺少参数 memory_id")).toBeInTheDocument();
    expect(container.textContent).not.toContain('"error"');
    expect(container.textContent).not.toContain("E_ARG");
  });

  it("strips the model-facing lead from plain error text", async () => {
    const user = userEvent.setup();
    renderCall("memory", '{"action":"search"}', "Error running memory: query is required");
    await user.click(screen.getByTestId("compact-tool-call-card"));
    expect(screen.getByText("query is required")).toBeInTheDocument();
  });

  it("expands a failed read instead of opening the file", async () => {
    const user = userEvent.setup();
    renderCall("read", '{"path":"missing.py"}', "Error reading missing.py: not found");
    const row = screen.getByTestId("compact-tool-call-card");
    await user.click(row);
    expect(openChatFile).not.toHaveBeenCalled();
    expect(row).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Error reading missing.py: not found")).toBeInTheDocument();
  });

  it("uses only the first line of a long error as the hover summary", async () => {
    const user = userEvent.setup();
    const longLine = "x".repeat(200);
    renderCall("memory", '{"action":"search"}', `Error: ${longLine}\nsecond line detail`);
    const row = screen.getByTestId("compact-tool-call-card");
    const title = row.getAttribute("title") ?? "";
    expect(title.endsWith("…")).toBe(true);
    expect(title).not.toContain("second line detail");
    await user.click(row);
    expect(screen.getByText(/second line detail/)).toBeInTheDocument();
  });

  it("keeps successful compact rows unchanged: glyph only, not expandable", () => {
    const { container } = renderCall("memory", '{"action":"search","query":"x"}', "[]");
    const row = screen.getByTestId("compact-tool-call-card");
    expect(row).toBeDisabled();
    expect(row).not.toHaveAttribute("aria-expanded");
    // 成功行的悬停提示是 detail 本身（长内容被截断时看全文），不是错误摘要。
    expect(row).toHaveAttribute("title", "x");
    expect(row).not.toHaveTextContent("成功");
    expect(container.querySelector(".lucide-check")).not.toBeNull();
    expect(container.querySelector(".lucide-chevron-right")).toBeNull();
  });
});
