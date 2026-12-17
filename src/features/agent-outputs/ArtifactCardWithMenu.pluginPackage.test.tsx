import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CMD } from "../../platform/commands";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { useEditorStore } from "../../stores/editorStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { usePluginFileOpenStore } from "../plugin-file-open/pluginFileOpenStore";
import { ArtifactCardWithMenu } from "./ArtifactCardWithMenu";
import { useArtifactActions } from "./useArtifactCard";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));
vi.mock("../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/accountScope")>()),
  requireAccountScopeToken: () => "scope",
}));

const RESOLVED = "D:\\workspace\\out\\writer-studio.seplugin";
const ITEM = {
  id: "out-1",
  fileName: "writer-studio.seplugin",
  storedPath: "legacy/out/writer-studio.seplugin",
  fileSize: 13_312,
  threadId: "thread-1",
};

function openedInEditor(): boolean {
  return useEditorStore
    .getState()
    .tabs.some((tab) => "path" in tab && (tab as { path?: string }).path === RESOLVED);
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmdMock.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === CMD.AGENT_OUTPUT_RESOLVE) return RESOLVED;
    if (cmd === CMD.FS_LIST_EXTERNAL_EDITORS) return [];
    return undefined;
  });
  useUiPreferences.setState({ values: {} });
  useArtifactOutputStore.setState({ panelHolds: 0, items: [] } as never);
  usePluginFileOpenStore.setState({ queue: [] });
});

describe("plugin package artifacts", () => {
  it("clicking the card queues install review and folds the panel, never the editor", async () => {
    const requestClosePanel = vi.fn();
    useArtifactOutputStore.setState({ requestClosePanel } as never);
    render(<ArtifactCardWithMenu item={ITEM} />);

    fireEvent.click(screen.getByRole("button", { name: /writer-studio\.seplugin/ }));

    await waitFor(() => expect(usePluginFileOpenStore.getState().queue).toEqual([RESOLVED]));
    expect(requestClosePanel).toHaveBeenCalled();
    expect(openedInEditor()).toBe(false);
    expect(invokeCmdMock).not.toHaveBeenCalledWith(CMD.FS_OPEN_PATH, expect.anything());
  });

  it("does not offer the built-in editor in the open-with menu", async () => {
    render(<ArtifactCardWithMenu item={ITEM} />);
    fireEvent.contextMenu(screen.getByRole("button", { name: /writer-studio\.seplugin/ }));

    expect(await screen.findByRole("menuitem", { name: "在文件夹中显示" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: /^内置编辑器/ })).not.toBeInTheDocument();
  });

  it("opening it in the workspace also goes to install review", async () => {
    const { result } = renderHook(() => useArtifactActions(ITEM));

    act(() => result.current.openWorkspace());

    await waitFor(() => expect(usePluginFileOpenStore.getState().queue).toEqual([RESOLVED]));
    expect(openedInEditor()).toBe(false);
  });
});
