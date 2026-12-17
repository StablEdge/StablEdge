import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { ToolPermissionCard } from "../../components/Chat/chatCards/ToolPermissionCard";
import { parseKnowledgeApproval } from "./knowledgeApprovalPayload";

vi.mock("../../components/Chat/ChatMarkdown", () => ({
  ChatMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));

beforeAll(async () => {
  await initI18n("zh-CN");
});

const UPLOAD_INPUT = {
  action: "drive_upload",
  action_name: "上传文件到云盘",
  local_path: "D:\\work\\报表.xlsx",
  file_name: "报表.xlsx",
  size_bytes: 2048,
  parent_uuid: "p".repeat(32),
  parent_name: "项目资料",
};

const REPLACE_INPUT = {
  action: "drive_replace",
  action_name: "替换云盘文件",
  object_uuid: "o".repeat(32),
  name: "计划.docx",
  old_size_bytes: 1024,
  old_updated_at: "2026-11-01T08:30:00Z",
  local_path: "D:\\work\\计划.docx",
  new_size_bytes: 3072,
};

function renderCard(toolInput: Record<string, unknown>) {
  const { unmount } = render(
    <ToolPermissionCard
      approvalId="d1"
      toolName="knowledge"
      toolInput={toolInput}
      approvalScope="single_call"
      status="pending"
      onApprove={vi.fn()}
    />,
  );
  const text = screen.getByTestId("knowledge-approval-details").textContent ?? "";
  const rawParamsShown = screen.queryByText("查看参数") !== null;
  unmount();
  return { text, rawParamsShown };
}

describe("parseKnowledgeApproval drive actions", () => {
  it("parses all four drive write payloads", () => {
    expect(parseKnowledgeApproval("knowledge", UPLOAD_INPUT)).toEqual({
      action: "drive_upload",
      localPath: "D:\\work\\报表.xlsx",
      fileName: "报表.xlsx",
      sizeBytes: 2048,
      parentName: "项目资料",
    });
    const replace = parseKnowledgeApproval("knowledge", REPLACE_INPUT);
    expect(replace).toMatchObject({
      action: "drive_replace",
      oldSizeBytes: 1024,
      newSizeBytes: 3072,
    });
    expect(replace?.action === "drive_replace" && replace.oldUpdatedAtMs).toBe(
      Date.parse("2026-11-01T08:30:00Z"),
    );
    expect(
      parseKnowledgeApproval("knowledge", { action: "drive_mkdir", parent_name: "根", name: "新" }),
    ).toEqual({ action: "drive_mkdir", parentName: "根", name: "新" });
    expect(
      parseKnowledgeApproval("knowledge", {
        action: "drive_favorite",
        name: "a",
        favorited: false,
      }),
    ).toEqual({ action: "drive_favorite", name: "a", favorited: false });
  });

  it("tolerates missing sizes and rejects malformed favorite", () => {
    const upload = parseKnowledgeApproval("knowledge", { action: "drive_upload", size_bytes: -1 });
    expect(upload?.action === "drive_upload" && upload.sizeBytes).toBeNull();
    const replace = parseKnowledgeApproval("knowledge", {
      action: "drive_replace",
      old_updated_at: "not a date",
    });
    expect(replace?.action === "drive_replace" && replace.oldUpdatedAtMs).toBeNull();
    expect(parseKnowledgeApproval("knowledge", { action: "drive_favorite" })).toBeNull();
    expect(parseKnowledgeApproval("memory", UPLOAD_INPUT)).toBeNull();
    expect(parseKnowledgeApproval("knowledge", { action: "drive_list" })).toBeNull();
  });
});

describe("drive approval card", () => {
  it("shows local path, size and target folder for upload", () => {
    const { text, rawParamsShown } = renderCard(UPLOAD_INPUT);
    expect(text).toContain("D:\\work\\报表.xlsx");
    expect(text).toContain("2.0 KB");
    expect(text).toContain("项目资料");
    expect(rawParamsShown).toBe(false);
  });

  it("shows old/new size and old modified time for replace", () => {
    const { text } = renderCard(REPLACE_INPUT);
    expect(text).toContain("计划.docx");
    expect(text).toContain("1.0 KB → 3.0 KB");
    expect(text).toContain("原文件修改时间");
    expect(text).toContain("2026");
  });

  it("shows parent and name for mkdir, and favorite direction", () => {
    const mkdir = renderCard({ action: "drive_mkdir", parent_name: "项目资料", name: "周报" });
    expect(mkdir.text).toContain("项目资料");
    expect(mkdir.text).toContain("周报");
    const favorite = renderCard({ action: "drive_favorite", name: "计划.docx", favorited: false });
    expect(favorite.text).toContain("取消收藏");
    expect(favorite.text).toContain("计划.docx");
  });
});
