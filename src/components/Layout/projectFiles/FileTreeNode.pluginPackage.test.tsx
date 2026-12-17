import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePluginFileOpenStore } from "../../../features/plugin-file-open/pluginFileOpenStore";

const openChatFile = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const invokeCmd = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const pane = vi.hoisted(() => ({ editor: true }));
const tree = vi.hoisted(() => ({ remote: false }));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("../../../features/chat-peek/openFromChat", () => ({ openChatFile }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
vi.mock("../../../features/chat-workspace/chatPaneVisibility", () => ({
  readChatPaneVisibility: () => ({ editor: pane.editor }),
}));
vi.mock("./FileTreeContext", () => ({
  useFileTree: () => ({
    openMenu: vi.fn(),
    reloadVersions: {},
    subscribeRefresh: () => () => undefined,
    expansionCommand: { nonce: 0, mode: "expand" },
    selectedPaths: [],
    selectPath: vi.fn(),
    dropExpandDir: null,
    remote: tree.remote,
  }),
}));
vi.mock("./useDirChildren", () => ({
  useDirChildren: () => ({
    children: null,
    loading: false,
    error: null,
    load: vi.fn(),
    reset: vi.fn(),
  }),
}));
vi.mock("./FileOpenChooser", () => ({
  FileOpenChooser: ({ path }: { path: string }) => <div data-testid="chooser">{path}</div>,
}));

import { FileTreeNode } from "./FileTreeNode";

const NAME = "writer-studio.SEPLUGIN";
const PATH = `D:\\proj\\out\\${NAME}`;

function clickNode() {
  render(<FileTreeNode entry={{ name: NAME, path: PATH, is_dir: false } as never} depth={0} />);
  fireEvent.click(screen.getByTitle(NAME));
}

beforeEach(() => {
  openChatFile.mockClear();
  invokeCmd.mockClear();
  pane.editor = true;
  tree.remote = false;
  usePluginFileOpenStore.setState({ queue: [] });
});

describe("FileTreeNode · plugin packages", () => {
  it("opens install review instead of the editor", async () => {
    clickNode();
    await waitFor(() => expect(usePluginFileOpenStore.getState().queue).toEqual([PATH]));
    expect(openChatFile).not.toHaveBeenCalled();
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("skips the open-with chooser when the editor pane is hidden", async () => {
    pane.editor = false;
    clickNode();
    await waitFor(() => expect(usePluginFileOpenStore.getState().queue).toEqual([PATH]));
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();
    expect(openChatFile).not.toHaveBeenCalled();
  });

  it("does not try to install remote packages", async () => {
    tree.remote = true;
    clickNode();
    await waitFor(() => expect(invokeCmd).not.toHaveBeenCalled());
    expect(usePluginFileOpenStore.getState().queue).toEqual([]);
    expect(openChatFile).not.toHaveBeenCalled();
  });
});
