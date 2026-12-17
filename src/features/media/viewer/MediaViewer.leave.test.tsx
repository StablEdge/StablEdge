import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MediaViewer } from "./MediaViewer";
import { pathItem } from "./mediaSource";
import { useMediaViewerStore } from "./mediaViewerStore";
import type { MediaItem } from "./mediaViewerTypes";

const FAIL_MESSAGE = "boom";
const host = vi.hoisted(() => ({
  failCommands: new Set<string>(),
  invoke: vi.fn(),
  deliver: vi.fn(),
  pickSave: vi.fn(),
  openChatFile: vi.fn(),
  openPicker: vi.fn(),
  openPlugin: vi.fn(),
  openWithSystem: vi.fn(),
  video: { status: "loading", size: null } as { status: string; size: number | null },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../../i18n", () => ({ i18n: { t: (key: string) => key } }));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: host.invoke,
}));
vi.mock("../../../platform/dialog", () => ({ pickSaveFilePath: host.pickSave }));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));
vi.mock("../../../platform/localFileDrag", () => ({ deliverPathsToChat: host.deliver }));
vi.mock("../../chat-peek/openFromChat", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chat-peek/openFromChat")>()),
  openChatFile: host.openChatFile,
}));
vi.mock("../../open-with/handlerPickerStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../open-with/handlerPickerStore")>()),
  openHandlerPicker: host.openPicker,
}));
vi.mock("../../open-with/openHandlers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../open-with/openHandlers")>()),
  supportsOtherApps: () => true,
}));
vi.mock("../../open-with/openWith", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../open-with/openWith")>()),
  openWithSystem: host.openWithSystem,
}));
vi.mock("../../plugin-editors/usePluginEditorMenuEntries", async () => {
  const { Puzzle } = await import("../../../shared/ui/icons");
  return {
    usePluginEditorMenuEntries: () => [
      { id: "plugin:p/e", label: "plugin-open", icon: Puzzle, run: host.openPlugin },
    ],
  };
});
vi.mock("../../../components/Chat/chatCards/openWithApps", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../components/Chat/chatCards/openWithApps")>()),
  loadExternalEditors: () =>
    Promise.resolve([{ id: "code", name: "Code", extensions: [], icon: null }]),
  editorsForPath: <T,>(all: T[]) => all,
}));
vi.mock("./useVideoBlobUrl", () => ({ useVideoBlobUrl: () => host.video }));

function imageItem(name: string): MediaItem {
  return { ...pathItem(`D:/pics/${name}`, "image"), src: `data:image/png;base64,${name}` };
}
const ITEMS = [imageItem("a.png"), imageItem("b.png"), imageItem("c.png")];
const NO_COMPOSER = "chat:mediaViewer.error.noComposer";

function state() {
  return useMediaViewerStore.getState();
}
function isOpen() {
  return state().items.length > 0;
}
function openViewer(items: MediaItem[] = ITEMS) {
  render(<MediaViewer />);
  act(() => state().show(items, 1, "thread-1"));
}
function menuItem(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-menu-item="${id}"]`);
  if (!found) throw new Error(`menu item ${id} missing`);
  return found;
}
function openTopBarMenu() {
  fireEvent.click(screen.getByRole("button", { name: "chat:mediaViewer.openWith" }));
}
function openContextMenu() {
  fireEvent.contextMenu(screen.getByRole("img", { name: "b.png" }));
}
function errorBar() {
  return screen.queryByTestId("media-viewer-error");
}

beforeEach(() => {
  act(() => state().close());
  host.failCommands.clear();
  host.invoke.mockReset();
  host.invoke.mockImplementation((cmd: string) =>
    host.failCommands.has(cmd) ? Promise.reject(new Error(FAIL_MESSAGE)) : Promise.resolve(null),
  );
  for (const fn of [host.deliver, host.pickSave, host.openChatFile, host.openPicker]) {
    fn.mockReset();
  }
  host.openPlugin.mockReset();
  host.openWithSystem.mockReset();
  host.deliver.mockReturnValue(true);
  host.openChatFile.mockResolvedValue(undefined);
  host.openWithSystem.mockResolvedValue(undefined);
  host.video = { status: "loading", size: null };
});

const failWith = (fn: { mockImplementation: (impl: () => never) => unknown }) => () =>
  fn.mockImplementation(() => {
    throw new Error(FAIL_MESSAGE);
  });

/** 「打开方式」里的关闭类动作：[名称, 菜单项 id, 让它失败]。 */
const OPEN_ENTRIES: Array<[string, string, () => void]> = [
  ["应用内编辑器", "builtin", () => host.openChatFile.mockRejectedValue(new Error(FAIL_MESSAGE))],
  ["系统默认程序", "default", () => host.failCommands.add("fs_open_path")],
  ["选择其他应用", "otherApp", failWith(host.openPicker)],
  ["插件编辑器", "plugin:p/e", failWith(host.openPlugin)],
  ["外部编辑器", "editor:code", () => host.failCommands.add("fs_open_in_external_editor")],
  ["在文件夹中显示", "reveal", () => host.failCommands.add("fs_reveal_in_explorer")],
];

describe("MediaViewer 带到别处的动作：成功后关闭", () => {
  it.each(OPEN_ENTRIES)("顶栏打开方式 · %s 成功 → 关闭", async (_label, id) => {
    openViewer();
    openTopBarMenu();
    await waitFor(() => menuItem(id));
    fireEvent.click(menuItem(id));
    await waitFor(() => expect(isOpen()).toBe(false));
  });

  it.each(OPEN_ENTRIES)("顶栏打开方式 · %s 失败 → 不关闭并报错", async (_label, id, fail) => {
    fail();
    openViewer();
    openTopBarMenu();
    await waitFor(() => menuItem(id));
    fireEvent.click(menuItem(id));
    expect(await screen.findByText(FAIL_MESSAGE)).toBeInTheDocument();
    expect(isOpen()).toBe(true);
  });

  it.each([...OPEN_ENTRIES, ["添加到输入框", "media.addToComposer", () => {}] as const])(
    "右键菜单 · %s 成功 → 关闭",
    async (_label, id) => {
      openViewer();
      openContextMenu();
      await waitFor(() => menuItem(id));
      fireEvent.click(menuItem(id));
      await waitFor(() => expect(isOpen()).toBe(false));
    },
  );

  it("右键菜单 · 添加到输入框没有输入框 → 不关闭，菜单里报原因", async () => {
    host.deliver.mockReturnValue(false);
    openViewer();
    openContextMenu();
    fireEvent.click(menuItem("media.addToComposer"));
    expect(await screen.findByText(NO_COMPOSER)).toBeInTheDocument();
    expect(isOpen()).toBe(true);
  });

  it("顶栏添加到输入框成功 → 关闭", async () => {
    openViewer();
    fireEvent.click(screen.getByRole("button", { name: "artifacts:menu.attach" }));
    await waitFor(() => expect(isOpen()).toBe(false));
    expect(host.deliver).toHaveBeenCalledWith(["D:/pics/b.png"]);
  });

  it("顶栏添加到输入框失败 → 不关闭，错误条可见；点关闭后错误条消失", async () => {
    host.deliver.mockReturnValue(false);
    openViewer();
    fireEvent.click(screen.getByRole("button", { name: "artifacts:menu.attach" }));
    const bar = await screen.findByTestId("media-viewer-error");
    expect(bar).toHaveTextContent("imageEditor.attachFailed");
    expect(bar).toHaveTextContent("mediaViewer.error.noComposer");
    expect(isOpen()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "mediaViewer.dismissError" }));
    expect(errorBar()).toBeNull();
    expect(isOpen()).toBe(true);
  });

  it("错误条在切换图片后清空", async () => {
    host.deliver.mockReturnValue(false);
    openViewer();
    fireEvent.click(screen.getByRole("button", { name: "artifacts:menu.attach" }));
    await screen.findByTestId("media-viewer-error");
    fireEvent.click(screen.getByRole("button", { name: "mediaViewer.next" }));
    expect(errorBar()).toBeNull();
  });

  it.each([
    ["成功 → 关闭", false],
    ["失败 → 不关闭并显示错误条", true],
  ])("超大视频「用系统播放器打开」%s", async (_label, fails) => {
    if (fails) host.openWithSystem.mockRejectedValue(new Error(FAIL_MESSAGE));
    host.video = { status: "tooLarge", size: Number.MAX_SAFE_INTEGER };
    openViewer([pathItem("D:/v/clip.mp4", "video")]);
    fireEvent.click(screen.getByRole("button", { name: "mediaViewer.videoTooLarge.openSystem" }));
    if (fails) {
      const bar = await screen.findByTestId("media-viewer-error");
      expect(bar).toHaveTextContent("mediaViewer.openFailed");
      expect(bar).toHaveTextContent(FAIL_MESSAGE);
      expect(isOpen()).toBe(true);
    } else {
      await waitFor(() => expect(isOpen()).toBe(false));
    }
    expect(host.openWithSystem).toHaveBeenCalledWith("D:/v/clip.mp4");
  });
});

describe("MediaViewer 留在预览里的动作：不关闭", () => {
  it("另存为成功 → 不关闭", async () => {
    host.pickSave.mockResolvedValue("D:/out/b.png");
    openViewer();
    fireEvent.click(screen.getByRole("button", { name: "artifacts:action.saveAs" }));
    await waitFor(() =>
      expect(host.invoke).toHaveBeenCalledWith("media_save_copy", expect.anything()),
    );
    expect(isOpen()).toBe(true);
    expect(errorBar()).toBeNull();
  });

  it("另存失败 → 不关闭，错误条显示另存失败", async () => {
    host.pickSave.mockResolvedValue("D:/out/b.png");
    host.failCommands.add("media_save_copy");
    openViewer();
    fireEvent.click(screen.getByRole("button", { name: "artifacts:action.saveAs" }));
    const bar = await screen.findByTestId("media-viewer-error");
    expect(bar).toHaveTextContent("mediaViewer.saveFailed");
    expect(isOpen()).toBe(true);
  });

  it.each([
    ["放大", "preview.zoomIn"],
    ["旋转", "preview.rotateLeft"],
    ["下一张", "mediaViewer.next"],
    ["上一张", "mediaViewer.prev"],
  ])("%s → 不关闭", (_label, name) => {
    openViewer();
    fireEvent.click(screen.getByRole("button", { name }));
    expect(isOpen()).toBe(true);
  });

  it.each([
    ["复制路径", "media.copyPath"],
    ["复制图片", "media.copyImage"],
    ["另存为", "media.saveAs"],
    ["转为 JPG", "media.convertJpg"],
  ])("右键菜单 · %s → 不关闭", async (_label, id) => {
    host.pickSave.mockResolvedValue(null);
    openViewer();
    openContextMenu();
    fireEvent.click(menuItem(id));
    await waitFor(() => expect(document.querySelector(`[data-menu-item="${id}"]`)).toBeNull());
    expect(isOpen()).toBe(true);
  });

  it("右键菜单 · 编辑图片 → 进入查看器内编辑态，不关闭", async () => {
    openViewer();
    openContextMenu();
    fireEvent.click(menuItem("media.edit"));
    await waitFor(() => expect(state().editMode).toBe(true));
    expect(isOpen()).toBe(true);
  });
});
