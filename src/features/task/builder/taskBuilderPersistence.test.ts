import { beforeEach, describe, expect, it, vi } from "vitest";
import { invokeCmd } from "../../../platform/invoke";
import { createSegment } from "../../../stores/renderTurns";
import {
  buildTaskBuilderHistory,
  loadTaskBuilderSegments,
  taskBuilderThreadId,
} from "./taskBuilderPersistence";

vi.mock("../../../platform/invoke", () => ({
  invokeCmd: vi.fn(),
}));

describe("taskBuilderPersistence", () => {
  beforeEach(() => {
    vi.mocked(invokeCmd).mockReset();
  });

  it("使用按任务稳定隐藏线程 ID", () => {
    expect(taskBuilderThreadId("task-1")).toBe("taskbuilder-task-1");
  });

  it("标准 segments 可构建多轮 history（含 thinking）", () => {
    const threadId = taskBuilderThreadId("task-1");
    const segments = [
      createSegment(threadId, "u1", 1, "user", "user", "创建翻译流程"),
      createSegment(threadId, "a1", 2, "assistant", "thinking", "先加节点"),
      createSegment(threadId, "a1", 3, "assistant", "assistant_final", "已创建。"),
    ];

    expect(buildTaskBuilderHistory(segments)).toEqual([
      { type: "human", role: "user", content: "创建翻译流程", anchor_seq: 1 },
      {
        type: "ai",
        role: "assistant",
        content: "已创建。",
        additional_kwargs: { reasoning_content: "先加节点" },
        anchor_seq: 2,
      },
    ]);
  });

  it("损坏 JSON 回退为空历史", async () => {
    vi.mocked(invokeCmd).mockResolvedValue("{broken");
    await expect(loadTaskBuilderSegments("taskbuilder-task-1")).resolves.toEqual([]);
  });
});
