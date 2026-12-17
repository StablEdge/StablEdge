import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { ToolPermissionCard } from "../../components/Chat/chatCards/ToolPermissionCard";
import { parseKnowledgeApproval } from "./knowledgeApprovalPayload";

// 渲染层换成纯文本桩：这里只验证「对比走 Markdown 渲染」，不测 XMarkdown 本身。
vi.mock("../../components/Chat/ChatMarkdown", () => ({
  ChatMarkdown: ({ content }: { content: string }) => (
    <div data-testid="rendered-markdown">{content}</div>
  ),
}));

beforeAll(async () => {
  await initI18n("zh-CN");
});

const UPDATE_INPUT = {
  action: "update",
  action_name: "修改知识库文档",
  object_uuid: "d".repeat(32),
  name: "安装指南",
  before_chars: 30,
  after_chars: 20,
  hunks: [
    { before: "旧段落", after: "**新段落**", before_truncated: false, after_truncated: true },
  ],
  omitted_hunks: 2,
};

describe("parseKnowledgeApproval", () => {
  it("parses update and rename payloads", () => {
    const update = parseKnowledgeApproval("knowledge", UPDATE_INPUT);
    expect(update).toMatchObject({ action: "update", name: "安装指南", omittedHunks: 2 });
    expect(update?.action === "update" && update.hunks[0].afterTruncated).toBe(true);
    expect(
      parseKnowledgeApproval("knowledge", { action: "rename", old_name: "旧", new_name: "新" }),
    ).toEqual({ action: "rename", oldName: "旧", newName: "新" });
  });

  it("ignores other tools and non-write actions", () => {
    expect(parseKnowledgeApproval("memory", UPDATE_INPUT)).toBeNull();
    expect(parseKnowledgeApproval("knowledge", { action: "read" })).toBeNull();
    expect(parseKnowledgeApproval("knowledge", { action: "update", hunks: "x" })).toBeNull();
  });
});

describe("knowledge approval card", () => {
  it("renders before/after through markdown, not raw params", () => {
    render(
      <ToolPermissionCard
        approvalId="k1"
        toolName="knowledge"
        toolInput={UPDATE_INPUT}
        approvalScope="single_call"
        status="pending"
        onApprove={vi.fn()}
      />,
    );
    const rendered = screen.getAllByTestId("rendered-markdown").map((node) => node.textContent);
    expect(rendered).toEqual(["旧段落", "**新段落**"]);
    expect(screen.getByText("修改前")).toBeInTheDocument();
    expect(screen.getByText("内容较长，仅显示开头部分")).toBeInTheDocument();
    expect(screen.getByText("另有 2 处修改未显示")).toBeInTheDocument();
    expect(screen.queryByText("查看参数")).not.toBeInTheDocument();
  });

  it("shows old and new name for rename", () => {
    render(
      <ToolPermissionCard
        approvalId="k2"
        toolName="knowledge"
        toolInput={{
          action: "rename",
          action_name: "重命名知识库文档",
          old_name: "旧名",
          new_name: "新名",
        }}
        approvalScope="single_call"
        status="pending"
        onApprove={vi.fn()}
      />,
    );
    const details = screen.getByTestId("knowledge-approval-details");
    expect(details.textContent).toContain("旧名");
    expect(details.textContent).toContain("新名");
    expect(screen.queryByTestId("rendered-markdown")).not.toBeInTheDocument();
  });
});
