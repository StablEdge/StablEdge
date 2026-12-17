import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { useChatStore } from "../../stores/chatStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_OPEN_WITH } from "../open-with/openWithConstants";
import { emptyPrefs, serializeOpenWithPrefs } from "../open-with/openWithPrefs";
import { useArtifactActions } from "./useArtifactCard";

const invokeCmdMock = vi.hoisted(() => vi.fn());
const openChatFileMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
}));

vi.mock("../chat-peek/openFromChat", () => ({
  openChatFile: openChatFileMock,
}));

vi.mock("../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope",
}));

describe("useArtifactActions", () => {
  beforeEach(() => {
    invokeCmdMock.mockReset();
    openChatFileMock.mockReset().mockResolvedValue(undefined);
    useUiPreferences.setState({ values: {} });
  });

  function renderReport() {
    return renderHook(() =>
      useArtifactActions({
        fileName: "report.docx",
        storedPath: "legacy/out/report.docx",
        fileSize: 10,
        threadId: "thread-1",
      }),
    );
  }

  it("opens by the default-open setting: in-app by default and folds the panel", async () => {
    const requestClosePanel = vi.fn();
    useArtifactOutputStore.setState({ requestClosePanel } as never);
    invokeCmdMock.mockResolvedValueOnce("D:\\workspace\\report.docx");
    const { result } = renderReport();

    act(() => result.current.openDefault());

    await waitFor(() =>
      expect(openChatFileMock).toHaveBeenCalledWith("D:\\workspace\\report.docx", {
        range: undefined,
        direct: false,
      }),
    );
    await waitFor(() => expect(requestClosePanel).toHaveBeenCalled());
  });

  it("opens with the system app when docx is set so, keeping the panel open", async () => {
    const requestClosePanel = vi.fn();
    useArtifactOutputStore.setState({ requestClosePanel } as never);
    useUiPreferences.setState({
      values: {
        [PREF_KEY_OPEN_WITH]: serializeOpenWithPrefs({ ...emptyPrefs(), exts: { docx: "system" } }),
      },
    });
    invokeCmdMock.mockResolvedValueOnce("D:\\workspace\\report.docx");
    const { result } = renderReport();

    act(() => result.current.openDefault());

    await waitFor(() =>
      expect(invokeCmdMock).toHaveBeenCalledWith(CMD.FS_OPEN_PATH, {
        path: "D:\\workspace\\report.docx",
      }),
    );
    expect(invokeCmdMock).toHaveBeenNthCalledWith(1, CMD.AGENT_OUTPUT_RESOLVE, {
      storedPath: "legacy/out/report.docx",
      threadId: "thread-1",
    });
    expect(openChatFileMock).not.toHaveBeenCalled();
    expect(requestClosePanel).not.toHaveBeenCalled();
  });

  it("resolves the artifact through its thread, asks the panel to close and opens it like a chat file", async () => {
    const requestClosePanel = vi.fn();
    useArtifactOutputStore.setState({ requestClosePanel } as never);
    invokeCmdMock.mockResolvedValueOnce("D:\\workspace\\report.docx");
    const { result } = renderHook(() =>
      useArtifactActions({
        fileName: "report.docx",
        storedPath: "legacy/out/report.docx",
        fileSize: 10,
        threadId: "thread-1",
      }),
    );

    act(() => result.current.openWorkspace());

    await waitFor(() =>
      expect(openChatFileMock).toHaveBeenCalledWith("D:\\workspace\\report.docx"),
    );
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AGENT_OUTPUT_RESOLVE, {
      storedPath: "legacy/out/report.docx",
      threadId: "thread-1",
    });
    expect(requestClosePanel).toHaveBeenCalled();
  });

  it("deletes through the host and drops the artifact from the list and the chat", async () => {
    useArtifactOutputStore.setState({ items: [{ id: "out-1" }, { id: "out-2" }] } as never);
    useChatStore.setState({
      fileOutputsByThread: { "thread-1": [{ id: "out-1" }, { id: "out-2" }] },
    } as never);
    invokeCmdMock.mockResolvedValueOnce({ file_deleted: true });
    const { result } = renderHook(() =>
      useArtifactActions({
        id: "out-1",
        fileName: "report.docx",
        storedPath: "D:\\out\\report.docx",
        fileSize: 10,
        threadId: "thread-1",
      }),
    );

    await act(() => result.current.remove());

    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.AGENT_OUTPUT_DELETE, {
      id: "out-1",
      scopeToken: "scope",
    });
    expect(useArtifactOutputStore.getState().items.map((item) => item.id)).toEqual(["out-2"]);
    expect(useChatStore.getState().fileOutputsByThread["thread-1"].map((item) => item.id)).toEqual([
      "out-2",
    ]);
  });
});
