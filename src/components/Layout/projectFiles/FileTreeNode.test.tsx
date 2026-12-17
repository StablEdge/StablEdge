import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { PREF_KEY_OPEN_WITH } from "../../../features/open-with/openWithConstants";
import { emptyPrefs, serializeOpenWithPrefs } from "../../../features/open-with/openWithPrefs";
import { useFileRevealStore } from "../../../stores/fileRevealStore";

const openChatFile = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const invokeCmd = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const pane = vi.hoisted(() => ({ editor: true }));
const tree = vi.hoisted(() => ({ remote: false }));
const selectPath = vi.hoisted(() => vi.fn());
const iconRenders = vi.hoisted(() => ({ count: 0 }));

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
    selectPath,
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
// 文件节点每渲染一次就画一次图标，用它数节点重渲次数。
vi.mock("../../fileIcons/FileIcon", () => ({
  FileIcon: () => {
    iconRenders.count += 1;
    return null;
  },
}));
vi.mock("./FileOpenChooser", () => ({
  FileOpenChooser: ({ path }: { path: string }) => <div data-testid="chooser">{path}</div>,
}));

import { FileTreeNode } from "./FileTreeNode";

const PATH = "D:\\proj\\报告.docx";

function renderNode(name = "报告.docx", path = PATH) {
  render(<FileTreeNode entry={{ name, path, is_dir: false } as never} depth={0} />);
  return screen.getByTitle(name);
}

function setPrefs(exts: Record<string, string>) {
  useUiPreferences.setState({
    values: {
      [PREF_KEY_OPEN_WITH]: serializeOpenWithPrefs({ ...emptyPrefs(), exts: exts as never }),
    },
  });
}

beforeEach(() => {
  openChatFile.mockClear();
  invokeCmd.mockClear();
  selectPath.mockClear();
  useFileRevealStore.setState({ target: null });
  pane.editor = true;
  tree.remote = false;
  useUiPreferences.setState({ values: {} });
});

describe("FileTreeNode (file tree entry)", () => {
  it("opens a file in-app by default when the editor pane is shown", async () => {
    fireEvent.click(renderNode());
    await waitFor(() =>
      expect(openChatFile).toHaveBeenCalledWith(PATH, { range: undefined, direct: false }),
    );
    expect(screen.queryByTestId("chooser")).not.toBeInTheDocument();
  });

  it("follows the default-open setting", async () => {
    setPrefs({ docx: "system" });
    fireEvent.click(renderNode());
    await waitFor(() => expect(invokeCmd).toHaveBeenCalledWith(CMD.FS_OPEN_PATH, { path: PATH }));
    expect(openChatFile).not.toHaveBeenCalled();
  });

  it("pops the chooser instead when the editor pane is hidden", async () => {
    pane.editor = false;
    setPrefs({ docx: "system" });
    fireEvent.click(renderNode());
    expect(await screen.findByTestId("chooser")).toHaveTextContent(PATH);
    expect(invokeCmd).not.toHaveBeenCalled();
    expect(openChatFile).not.toHaveBeenCalled();
  });

  it("never asks the system to open remote files the app cannot show", async () => {
    tree.remote = true;
    setPrefs({ docx: "system" });
    fireEvent.click(renderNode());
    await waitFor(() =>
      expect(openChatFile).toHaveBeenCalledWith(PATH, { range: undefined, direct: false }),
    );
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("selects a directory that is itself the reveal target, not only files", () => {
    const dir = "D:\\proj\\docs";
    // jsdom 没有 scrollIntoView。
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    render(<FileTreeNode entry={{ name: "docs", path: dir, is_dir: true } as never} depth={0} />);
    act(() => useFileRevealStore.getState().reveal(dir));
    expect(selectPath).toHaveBeenCalledWith(dir);
    expect(scrollIntoView).toHaveBeenCalled();
  });

  it("does not re-render for a reveal aimed elsewhere, but still answers its own", () => {
    // 打开别的文件时整棵树跟着重渲，大仓库里一次要好几秒。
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    renderNode();
    const before = iconRenders.count;
    act(() => useFileRevealStore.getState().reveal("D:\\proj\\其他.docx"));
    act(() => useFileRevealStore.getState().reveal("D:\\other\\报告.docx"));
    expect(iconRenders.count).toBe(before);
    expect(selectPath).not.toHaveBeenCalled();
    act(() => useFileRevealStore.getState().reveal(PATH));
    expect(selectPath).toHaveBeenCalledWith(PATH);
  });

  it("only expands an ancestor directory without selecting it", () => {
    const dir = "D:\\proj\\docs";
    render(<FileTreeNode entry={{ name: "docs", path: dir, is_dir: true } as never} depth={0} />);
    act(() => useFileRevealStore.getState().reveal(`${dir}\\a.md`));
    expect(selectPath).not.toHaveBeenCalled();
  });
});
