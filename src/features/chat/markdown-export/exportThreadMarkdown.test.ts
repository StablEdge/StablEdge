import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Thread } from "../../../entities/chat/types";
import { CMD } from "../../../platform/commands";

const pickSaveFilePath = vi.hoisted(() => vi.fn());
const invokeCmd = vi.hoisted(() => vi.fn());
const alertSpy = vi.hoisted(() => vi.fn());
const chatState = vi.hoisted(() => ({
  threads: [] as Thread[],
  streamingByThread: {} as Record<string, { turnId: string; streamId: string }>,
}));

vi.mock("../../../platform/dialog", () => ({ pickSaveFilePath }));
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn() } }));
vi.mock("../../../i18n/t", () => ({
  tWorkspace: (key: string, options?: Record<string, unknown>) =>
    options ? `${key}${JSON.stringify(options)}` : key,
}));
vi.mock("../../../stores/chatStore", () => ({
  useChatStore: { getState: () => chatState },
}));
vi.mock("../../../stores/chatActions/threadTitle", () => ({
  resolveThreadDisplayTitle: (title: string) => title,
}));

import { EXPORT_FAILED_I18N_KEY, exportThreadMarkdown } from "./exportThreadMarkdown";

const THREAD: Thread = { id: "t1", title: "对话", createdAt: 1, updatedAt: 1 };
const SEGMENTS = [
  {
    id: "s1",
    threadId: "t1",
    turnId: "u1",
    seqNo: 1,
    createdAt: 1,
    role: "user",
    segType: "user",
    content: "你好",
  },
];

beforeEach(() => {
  pickSaveFilePath.mockReset();
  invokeCmd.mockReset();
  alertSpy.mockReset();
  vi.stubGlobal("window", { alert: alertSpy });
  chatState.threads = [];
  chatState.streamingByThread = {};
});

describe("exportThreadMarkdown", () => {
  it("取消另存为时不读库也不写文件", async () => {
    pickSaveFilePath.mockResolvedValue(null);
    await expect(exportThreadMarkdown(THREAD)).resolves.toBe(false);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("读全量段并写文件，默认文件名带标题与日期，分叉写父标题", async () => {
    chatState.threads = [{ id: "p1", title: "父对话", createdAt: 1, updatedAt: 1 }];
    pickSaveFilePath.mockResolvedValue("D:/out.md");
    invokeCmd.mockImplementation(async (cmd: string) =>
      cmd === CMD.THREAD_MESSAGES_LOAD ? JSON.stringify(SEGMENTS) : undefined,
    );
    const thread = { ...THREAD, forkedFrom: { threadId: "p1", anchorTurnId: "a", forkedAt: 1 } };
    await expect(exportThreadMarkdown(thread)).resolves.toBe(true);
    expect(pickSaveFilePath.mock.calls[0][0].defaultPath).toMatch(/^对话-\d{8}\.md$/);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_MESSAGES_LOAD, { threadId: "t1" });
    const write = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.FS_WRITE_TEXT);
    expect(write?.[1].path).toBe("D:/out.md");
    expect(write?.[1].content).toContain("你好");
    expect(write?.[1].content).toContain("父对话");
  });

  it("写入失败时提示", async () => {
    pickSaveFilePath.mockResolvedValue("D:/out.md");
    invokeCmd.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.THREAD_MESSAGES_LOAD) return JSON.stringify(SEGMENTS);
      throw new Error("disk full");
    });
    await expect(exportThreadMarkdown(THREAD)).resolves.toBe(false);
    expect(alertSpy).toHaveBeenCalledWith(`${EXPORT_FAILED_I18N_KEY}{"error":"disk full"}`);
  });
});
