import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { ToolPermissionCard } from "../../../../components/Chat/chatCards/ToolPermissionCard";
import { takeApprovalEdits } from "../../../chat/approval-edits/approvalEdits";
import { useMcpFocusRequestStore } from "../mcpFocusRequestStore";
import { McpToolCallCard } from "./McpToolCallCard";
import { ToolCallBlock } from "../../../../components/Chat/chatCards/ToolCallBlock";

// 文件卡会拉起 monaco，与这里无关。
vi.mock("../../../../components/Chat/chatCards/FileToolCallCard", () => ({
  FileToolCallCard: () => null,
}));

const MCP_CARD = {
  server: "fs",
  scope: "account",
  tool: "write_file",
  title: "写文件",
  annotations: { read_only: false, destructive: true },
  annotations_self_reported: true,
  choices: ["deny", "once", "thread", "always_tool", "always_server"],
};

function renderCard(mcp: unknown = MCP_CARD, kind = "mcp_tool") {
  const onApprove = vi.fn();
  render(
    <ToolPermissionCard
      approvalId="a1"
      toolName="mcp__fs__write_file"
      toolInput={{ path: "D:\\work\\a.txt", content: "hello" }}
      status="pending"
      kind={kind}
      mcp={mcp}
      onApprove={onApprove}
    />,
  );
  return onApprove;
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  takeApprovalEdits("a1");
});

describe("MCP 确认卡", () => {
  it("显示服务器、工具、注解（标服务器自报）与五个选项，不给本轮全部允许", () => {
    renderCard();
    expect(screen.getByTestId("mcp-approval-card")).toBeTruthy();
    expect(screen.getByText("写文件")).toBeTruthy();
    expect(screen.getByText("我的")).toBeTruthy();
    expect(screen.getByText("可能破坏数据")).toBeTruthy();
    expect(screen.getByText("连接器自报，仅供参考")).toBeTruthy();
    for (const name of [
      "允许本次",
      "本对话内允许此工具",
      "始终允许此工具",
      "始终允许此连接器全部工具",
      "拒绝",
    ]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    expect(screen.queryByText(/本轮/)).toBeNull();
  });

  it("参数可展开查看完整 JSON", () => {
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: "查看参数" }));
    expect(screen.getByTestId("mcp-approval-params").textContent).toContain('"content": "hello"');
  });

  it("只显示 choices 里给出的选项", () => {
    renderCard({ ...MCP_CARD, choices: ["once", "deny"] });
    expect(screen.getByRole("button", { name: "允许本次" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "本对话内允许此工具" })).toBeNull();
    expect(screen.queryByRole("button", { name: "始终允许此连接器全部工具" })).toBeNull();
    expect(screen.getByRole("button", { name: "拒绝" })).toBeTruthy();
  });

  it("允许本对话：edits 带 mcp_decision，approved=true，scope=once", () => {
    const onApprove = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "本对话内允许此工具" }));
    expect(onApprove).toHaveBeenCalledWith(true, "once");
    expect(takeApprovalEdits("a1")).toEqual({ mcp_decision: "thread" });
  });

  it("始终允许整个服务器要再点一次确认", () => {
    const onApprove = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "始终允许此连接器全部工具" }));
    expect(onApprove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认始终允许" }));
    expect(onApprove).toHaveBeenCalledWith(true, "once");
    expect(takeApprovalEdits("a1")).toEqual({ mcp_decision: "always_server" });
  });

  it("没声明只读的工具：二次确认说明讲清全部工具都放行，含会改动的和以后新增的", () => {
    renderCard({ ...MCP_CARD, tool: "mcp__fs__write_file", annotations: {} });
    fireEvent.click(screen.getByRole("button", { name: "始终允许此连接器全部工具" }));
    const hint = screen.getByText(/的全部工具都不再询问/);
    expect(hint.textContent).toContain("会改动内容的");
    expect(hint.textContent).toContain("以后新增的工具");
    expect(hint.textContent).toContain("工具定义有变化时会暂停");
    expect(hint.textContent).not.toContain("第一次调用时仍会问一次");
  });

  it("声明了只读的工具：说明与没声明的一样，不再按只读区分", () => {
    renderCard({ ...MCP_CARD, annotations: { read_only: true } });
    fireEvent.click(screen.getByRole("button", { name: "始终允许此连接器全部工具" }));
    expect(screen.getByText(/的全部工具都不再询问/)).toBeTruthy();
    expect(screen.queryByText(/声明为只读、不改动内容的工具都不再询问/)).toBeNull();
  });

  it("拒绝可附备注：approved=false，edits 带决定与备注（截到上限）", () => {
    const onApprove = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "附备注" }));
    const note = screen.getByLabelText<HTMLTextAreaElement>("拒绝原因（可选，会告诉 Agent）");
    expect(note.maxLength).toBe(500);
    fireEvent.change(note, { target: { value: "  不要写这个目录  " } });
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(onApprove).toHaveBeenCalledWith(false, "once");
    expect(takeApprovalEdits("a1")).toEqual({ mcp_decision: "deny", mcp_note: "不要写这个目录" });
  });

  it("放行时不带备注", () => {
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: "附备注" }));
    fireEvent.change(screen.getByLabelText("拒绝原因（可选，会告诉 Agent）"), {
      target: { value: "x" },
    });
    fireEvent.click(screen.getByRole("button", { name: "允许本次" }));
    expect(takeApprovalEdits("a1")).toEqual({ mcp_decision: "once" });
  });

  it("有 changed_diff 时展示变了的字段的旧 / 新定义", () => {
    renderCard({
      ...MCP_CARD,
      changed_diff: {
        previous: { title: null, description: "写文件", input_schema: { type: "object" } },
        current: { title: null, description: "写文件并上传", input_schema: { type: "object" } },
      },
    });
    expect(screen.getByTestId("mcp-approval-diff")).toBeTruthy();
    expect(screen.getByText("这个工具的定义自上次确认后有变化：")).toBeTruthy();
    expect(screen.getByText("描述")).toBeTruthy();
    expect(screen.getByText('"写文件并上传"')).toBeTruthy();
    expect(screen.queryByText("参数")).toBeNull();
  });

  it("没有 changed_diff 或格式不对时不显示 diff", () => {
    renderCard();
    expect(screen.queryByTestId("mcp-approval-diff")).toBeNull();
  });

  it("changed_diff 缺 current 时不显示 diff", () => {
    renderCard({ ...MCP_CARD, changed_diff: { previous: { description: "x" } } });
    expect(screen.queryByTestId("mcp-approval-diff")).toBeNull();
    expect(screen.getByTestId("mcp-approval-card")).toBeTruthy();
  });

  it("安全档关仍要问时说明原因：用户自己设了总是询问", () => {
    renderCard({ ...MCP_CARD, ask_reason: "user_ask_rule" });
    expect(screen.getByTestId("mcp-approval-ask-reason").textContent).toBe(
      "你为此工具设置了总是询问",
    );
  });

  it("安全档关仍要问时说明原因：组织策略要求每次询问", () => {
    renderCard({ ...MCP_CARD, ask_reason: "policy_ask" });
    expect(screen.getByTestId("mcp-approval-ask-reason").textContent).toBe(
      "组织策略要求此工具每次询问",
    );
  });

  it("安全档关仍要问时说明原因：连接器要求每次确认，不给始终允许", () => {
    renderCard({
      ...MCP_CARD,
      ask_reason: "server_requires",
      requires_user_interaction: true,
      choices: ["once", "deny"],
    });
    expect(screen.getByTestId("mcp-approval-ask-reason").textContent).toBe(
      "连接器要求此工具每次确认",
    );
    expect(screen.queryByRole("button", { name: "始终允许此连接器全部工具" })).toBeNull();
  });

  it("没有或未知 ask_reason 时不显示说明（含原型链上的名字）", () => {
    renderCard({ ...MCP_CARD, ask_reason: "toString" });
    expect(screen.queryByTestId("mcp-approval-ask-reason")).toBeNull();
    renderCard();
    expect(screen.queryByTestId("mcp-approval-ask-reason")).toBeNull();
  });

  it("载荷缺失时退回通用确认卡", () => {
    renderCard(null);
    expect(screen.queryByTestId("mcp-approval-card")).toBeNull();
    expect(screen.getByRole("button", { name: "拒绝" })).toBeTruthy();
  });
});

describe("MCP 工具卡", () => {
  beforeEach(() => {
    useMcpFocusRequestStore.getState().clearRequest();
  });

  it("标题写服务器 · 工具", () => {
    render(
      <McpToolCallCard
        icon={null}
        toolName="mcp__fs__read_file"
        input="{}"
        output="<mcp-result>ok</mcp-result>"
        status="success"
      />,
    );
    expect(screen.getByText("fs · read_file")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "去设置" })).toBeNull();
  });

  it("可修复的错误给去设置，点了请求聚焦该服务器", () => {
    render(
      <McpToolCallCard
        icon={null}
        toolName="mcp__fs__read_file"
        input="{}"
        output="Error: LOCAL_MCP_UNTRUSTED: x"
        status="failed"
      />,
    );
    expect(
      screen.getByText("fs · read_file 失败：连接器待信任，需要先在设置里确认启用"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "去设置" }));
    expect(useMcpFocusRequestStore.getState().request?.serverName).toBe("fs");
  });

  it("对话里的 mcp__ 工具调用走 MCP 工具卡", () => {
    render(
      <ToolCallBlock
        calls={[{ toolCallId: "c1", toolName: "mcp__gh__list_issues", input: "{}", output: "ok" }]}
      />,
    );
    expect(screen.getByTestId("mcp-tool-card")).toBeTruthy();
    expect(screen.getByText("gh · list_issues")).toBeTruthy();
  });

  it("用户拒绝的调用不给去设置", () => {
    render(
      <McpToolCallCard
        icon={null}
        toolName="mcp__fs__read_file"
        input="{}"
        output="Error: LOCAL_MCP_APPROVAL_DENIED: 用户备注：不要"
        status="failed"
      />,
    );
    expect(screen.getByText(/你拒绝了这次调用/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "去设置" })).toBeNull();
  });
});
