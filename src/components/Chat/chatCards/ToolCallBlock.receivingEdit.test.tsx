/**
 * 写文件调用的参数还没收齐就被中断：轮次结束后不再显示流光的「正在创建 / 编辑」，改显示「已中断」。
 */
import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { receivingFileEdit } from "../../../features/chat/tool-activity/receivingFileEdit";
import { FileToolCallCard } from "./FileToolCallCard";
import { ToolCallBlock } from "./ToolCallBlock";

const invokeCmd = vi.hoisted(() => vi.fn(async () => []));
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../editor/MiniMonacoDiff", () => ({ MiniMonacoDiff: () => null }));

const PARTIAL_CREATE = '{"action":"create","path":"src/a.txt","content":"hel';
const FULL_MODIFY = JSON.stringify({ path: "src/a.ts", old_text: "a", new_text: "b" });
const CREATING_TEXT = "正在创建";
const INTERRUPTED_TEXT = "已中断";
const WRITING_TEXT = "写入中";

function partialCall(extra: Record<string, unknown> = {}) {
  return { toolCallId: "c1", toolName: "text_file", input: PARTIAL_CREATE, ...extra };
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("半截写文件调用的中断态", () => {
  it("流式中：仍显示正在创建", () => {
    render(<ToolCallBlock calls={[partialCall()]} />);
    expect(screen.getByText(new RegExp(CREATING_TEXT))).toBeInTheDocument();
  });

  it("轮次已结束：不再显示正在创建，显示已中断", () => {
    render(<ToolCallBlock calls={[partialCall()]} turnEnded />);
    expect(screen.queryByText(new RegExp(CREATING_TEXT))).toBeNull();
    expect(screen.getByText(INTERRUPTED_TEXT)).toBeInTheDocument();
  });

  it("带取消标记的调用不再算「还在接收参数」", () => {
    expect(receivingFileEdit(partialCall())).not.toBeNull();
    expect(receivingFileEdit(partialCall({ cancelled: true }))).toBeNull();
  });
});

describe("FileToolCallCard 无结果时的状态", () => {
  it("流式中显示写入中；轮次结束或被取消显示中性的已中断", () => {
    const { rerender } = render(<FileToolCallCard toolName="file_modify" input={FULL_MODIFY} />);
    expect(screen.getByText(WRITING_TEXT)).toBeInTheDocument();
    rerender(<FileToolCallCard toolName="file_modify" input={FULL_MODIFY} turnEnded />);
    expect(screen.queryByText(WRITING_TEXT)).toBeNull();
    const tag = screen.getByText(INTERRUPTED_TEXT).closest("[data-status-tone]");
    expect(tag?.getAttribute("data-status-tone")).toBe("off");
    rerender(<FileToolCallCard toolName="file_modify" input={FULL_MODIFY} cancelled />);
    expect(screen.getByText(INTERRUPTED_TEXT)).toBeInTheDocument();
  });

  it("有结果时照旧显示已写入", () => {
    render(<FileToolCallCard toolName="file_modify" input={FULL_MODIFY} output="ok" turnEnded />);
    expect(screen.queryByText(INTERRUPTED_TEXT)).toBeNull();
  });
});
