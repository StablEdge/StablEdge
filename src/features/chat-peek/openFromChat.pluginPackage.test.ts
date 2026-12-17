import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePluginFileOpenStore } from "../plugin-file-open/pluginFileOpenStore";

const openFile = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const revealRange = vi.hoisted(() => vi.fn());
const openFilePeek = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const showEditorPane = vi.hoisted(() => vi.fn());
const pane = vi.hoisted(() => ({ editor: false }));

vi.mock("../../stores/editorStore", () => ({
  useEditorStore: { getState: () => ({ openFile, revealRange }) },
}));
vi.mock("../../stores/workspacePath", () => ({ resolveWorkspacePath: (path: string) => path }));
vi.mock("../chat-workspace/chatPaneVisibility", () => ({
  readChatPaneVisibility: () => ({ editor: pane.editor }),
}));
vi.mock("./chatPeekStore", () => ({
  openFilePeek,
  openWebPeek: vi.fn(),
  resolveFileRange: vi.fn(() => null),
  showEditorPane,
}));

import { openChatFile } from "./openFromChat";
import { revealCodeReference } from "../../components/editor/revealCodeReference";

const PACKAGE = "D:\\out\\writer-studio.SEPLUGIN";

function queue() {
  return usePluginFileOpenStore.getState().queue;
}

beforeEach(() => {
  openFile.mockClear();
  revealRange.mockClear();
  openFilePeek.mockClear();
  showEditorPane.mockClear();
  pane.editor = false;
  usePluginFileOpenStore.setState({ queue: [] });
});

describe("openChatFile with plugin packages", () => {
  it("queues install review instead of the peek window or the editor", async () => {
    await openChatFile(PACKAGE);
    expect(queue()).toEqual([PACKAGE]);
    expect(openFilePeek).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
  });

  it("does the same for Ctrl-click and when the editor pane is shown", async () => {
    pane.editor = true;
    await openChatFile(PACKAGE, { direct: true, range: { start: 1, end: 2 } });
    expect(queue()).toEqual([PACKAGE]);
    expect(showEditorPane).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
    expect(revealRange).not.toHaveBeenCalled();
  });

  it("still opens ordinary files as before", async () => {
    await openChatFile("D:/out/notes.md");
    expect(openFilePeek).toHaveBeenCalledWith("D:/out/notes.md", undefined);
    expect(queue()).toEqual([]);
  });
});

describe("revealCodeReference with plugin packages", () => {
  it("queues install review instead of revealing a range in the editor", () => {
    revealCodeReference(PACKAGE, 1, 3);
    expect(queue()).toEqual([PACKAGE]);
    expect(revealRange).not.toHaveBeenCalled();
    revealCodeReference("D:/src/a.ts", 1, 3);
    expect(revealRange).toHaveBeenCalledWith("D:/src/a.ts", 1, 3);
  });
});
