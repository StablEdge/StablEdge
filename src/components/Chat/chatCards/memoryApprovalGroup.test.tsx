/**
 * Q-286 记忆确认卡：相近提示、额度与查重读不到、合卡人数，以及失效卡按原因说明。
 */
import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { parseMemoryApproval } from "./memoryApprovalPayload";
import { MemoryApprovalDetails } from "./MemoryApprovalDetails";
import { ToolPermissionCard } from "./ToolPermissionCard";

beforeAll(async () => {
  await initI18n("zh-CN");
});

const memoryInput = (extra: Record<string, unknown> = {}) => ({
  action: "append",
  scope: "user",
  kind: "experience",
  title: "构建缓存",
  summary: "先清缓存再编",
  text_chars: 6,
  ...extra,
});

describe("parseMemoryApproval（Q-286 字段）", () => {
  it("读出相近条目与读不到上下文；缺字段时为空", () => {
    const payload = parseMemoryApproval(
      "memory",
      memoryInput({
        similar_to: { id: "m-1", title: " 构建缓存清理 ", match: "near", similarity: 0.93 },
        context_unavailable: true,
      }),
    );
    expect(payload?.similarTo).toEqual({ id: "m-1", title: "构建缓存清理" });
    expect(payload?.contextUnavailable).toBe(true);
    const plain = parseMemoryApproval("memory", memoryInput({ similar_to: { title: "无 id" } }));
    expect(plain?.similarTo).toBeNull();
    expect(plain?.contextUnavailable).toBe(false);
  });
});

describe("MemoryApprovalDetails 提示行", () => {
  it("相近、读不到、合卡各一行；合卡人数不含这张", () => {
    const payload = parseMemoryApproval(
      "memory",
      memoryInput({ similar_to: { id: "m-1", title: "构建缓存清理" }, context_unavailable: true }),
    );
    render(<MemoryApprovalDetails payload={payload!} groupSize={3} />);
    expect(screen.getByTestId("memory-approval-similar")).toHaveTextContent("构建缓存清理");
    expect(screen.getByTestId("memory-approval-context-unavailable")).toBeInTheDocument();
    expect(screen.getByTestId("memory-approval-group")).toHaveTextContent("还有 2 张");
  });

  it("不合卡（无人数或只有自己）时不显示人数行", () => {
    const payload = parseMemoryApproval("memory", memoryInput());
    const { rerender } = render(<MemoryApprovalDetails payload={payload!} />);
    expect(screen.queryByTestId("memory-approval-group")).toBeNull();
    rerender(<MemoryApprovalDetails payload={payload!} groupSize={1} />);
    expect(screen.queryByTestId("memory-approval-group")).toBeNull();
    expect(screen.queryByTestId("memory-approval-similar")).toBeNull();
  });
});

describe("失效卡按原因说明", () => {
  const expired = (expiredReason?: "timeout" | "stream_ended" | "unknown") =>
    render(
      <ToolPermissionCard
        approvalId="a1"
        toolName="memory"
        toolInput={memoryInput()}
        status="expired"
        expiredReason={expiredReason}
        onApprove={vi.fn()}
      />,
    );

  it("超时与流已结束各有一句，原因不明用通用说明", () => {
    expired("timeout").unmount();
    expired("stream_ended").unmount();
    expired("unknown");
    expect(screen.getByText(/后台服务重启/)).toBeInTheDocument();
  });

  it("超时：说明等待已超时", () => {
    expired("timeout");
    expect(screen.getByText(/等待已超时/)).toBeInTheDocument();
  });

  it("流已结束：说明这一轮已结束或中断", () => {
    expired("stream_ended");
    expect(screen.getByText(/这一轮已结束或中断/)).toBeInTheDocument();
  });
});
