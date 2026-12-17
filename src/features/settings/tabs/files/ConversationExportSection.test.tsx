import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { CMD } from "../../../../platform/commands";
import { useChatStore } from "../../../../stores/chatStore";

const { invokeCmd, pickSaveFilePath } = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  pickSaveFilePath: vi.fn(),
}));

vi.mock("../../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../../platform/dialog", () => ({ pickSaveFilePath }));
vi.mock("../../../../api/appInfo", () => ({
  getAppVersionInfo: () => Promise.resolve({ version: "9.9.9", platform: "windows" }),
}));

import { ConversationExportSection } from "./ConversationExportSection";

const threads = [
  { id: "t-other", title: "Other" },
  { id: "t-active", title: "Active chat" },
];
const SAVE_PATH = "D:/exports/out.json";

/** 只读纪律：除这三个命令外的任何调用都视为越权（尤其是写 user.db 的命令）。 */
const ALLOWED_COMMANDS = new Set<string>([
  CMD.THREAD_LIST,
  CMD.THREAD_MESSAGES_LOAD,
  CMD.FS_WRITE_TEXT,
]);

describe("ConversationExportSection", () => {
  beforeEach(async () => {
    await initI18n("en-US");
    invokeCmd.mockReset();
    pickSaveFilePath.mockReset();
    invokeCmd.mockImplementation(async (command: string) => {
      if (command === CMD.THREAD_LIST) return threads;
      if (command === CMD.THREAD_MESSAGES_LOAD) return JSON.stringify([{ seqNo: 1 }]);
      return undefined;
    });
    useChatStore.setState({ activeThreadId: "t-active" });
  });

  it("默认选中当前对话，导出时只读持久层并写到用户选的文件", async () => {
    pickSaveFilePath.mockResolvedValue(SAVE_PATH);
    render(<ConversationExportSection />);

    expect(await screen.findByRole("button", { name: "Conversation" })).toHaveTextContent(
      "Active chat",
    );
    fireEvent.click(screen.getByRole("button", { name: "Export" }));

    await screen.findByText(`Exported to ${SAVE_PATH}`);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.THREAD_MESSAGES_LOAD, { threadId: "t-active" });
    const writeCall = invokeCmd.mock.calls.find(([command]) => command === CMD.FS_WRITE_TEXT);
    expect(writeCall?.[1].path).toBe(SAVE_PATH);
    const written = JSON.parse(writeCall?.[1].content as string);
    expect(written).toMatchObject({
      thread: { id: "t-active" },
      persisted: { segments: [{ seqNo: 1 }] },
      store: { isActiveThread: true },
      app: { version: "9.9.9" },
    });
    for (const [command] of invokeCmd.mock.calls) expect(ALLOWED_COMMANDS.has(command)).toBe(true);
  });

  it("用户取消另存为时不读消息也不写文件", async () => {
    pickSaveFilePath.mockResolvedValue(null);
    render(<ConversationExportSection />);
    await screen.findByRole("button", { name: "Conversation" });
    fireEvent.click(screen.getByRole("button", { name: "Export" }));

    await waitFor(() => expect(pickSaveFilePath).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Export" })).toBeEnabled());
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.THREAD_MESSAGES_LOAD, expect.anything());
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.FS_WRITE_TEXT, expect.anything());
  });

  it("没有对话时禁用导出", async () => {
    invokeCmd.mockImplementation(async () => []);
    render(<ConversationExportSection />);
    expect(await screen.findByText("No conversations to export")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
  });
});
