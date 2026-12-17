import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CommandError } from "../../../platform/invoke";
import { ERROR_CODE } from "../../../platform/errorCodes";
import { useSystemReminderStore } from "../../system-reminders";
import { AnnotatorExportError, EXPORT_ERROR_ENCODE_FAILED } from "../image-editor/exportImage";
import { MediaEditMode } from "./MediaEditMode";
import { pathItem, srcItem } from "./mediaSource";
import type { MediaItem, MediaViewerOrigin } from "./mediaViewerTypes";

const fake = vi.hoisted(() => ({
  changes: 0,
  exportPng: null as null | (() => Promise<Blob>),
  reset: () => {},
  setDirty: null as null | ((count: number) => void),
  onEscape: undefined as undefined | (() => void),
  keyboardEnabled: true,
}));
const platform = vi.hoisted(() => ({
  pickSaveFilePath: vi.fn(),
  invokeCmd: vi.fn(),
  deliverPathsToChat: vi.fn(),
}));
const chat = vi.hoisted(() => ({ activeThreadId: null as string | null }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && "count" in options ? `${key}:${String(options.count)}` : key,
  }),
}));
vi.mock("../../../i18n", () => ({
  i18n: { t: (key: string) => (key === "imageEditor.fileNameSuffix" ? "-标注" : key) },
}));
vi.mock("../../../platform/dialog", () => ({ pickSaveFilePath: platform.pickSaveFilePath }));
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: platform.invokeCmd,
}));
vi.mock("../../../platform/localFileDrag", () => ({
  deliverPathsToChat: platform.deliverPathsToChat,
}));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope-1" }));
vi.mock("../../../stores/chatStore", () => ({
  useChatStore: { getState: () => ({ activeThreadId: chat.activeThreadId }) },
}));
vi.mock("../../../platform/log", () => ({ logger: { warn: vi.fn(), info: vi.fn() } }));
vi.mock("../image-editor/ImageAnnotator", async () => {
  const { useImperativeHandle } = await import("react");
  type Handle = { exportPng: () => Promise<Blob>; hasChanges: () => boolean; reset: () => void };
  function ImageAnnotator(props: {
    onDirtyChange?: (count: number) => void;
    onEscape?: () => void;
    keyboardEnabled?: boolean;
    ref?: import("react").Ref<Handle>;
  }) {
    fake.setDirty = (count) => {
      fake.changes = count;
      props.onDirtyChange?.(count);
    };
    fake.onEscape = props.onEscape;
    fake.keyboardEnabled = props.keyboardEnabled ?? true;
    useImperativeHandle(props.ref, () => ({
      exportPng: () => fake.exportPng?.() ?? Promise.resolve(new Blob(["png"])),
      hasChanges: () => fake.changes > 0,
      reset: () => fake.reset(),
    }));
    return <div data-testid="fake-annotator" />;
  }
  return { ImageAnnotator };
});

const ITEM = pathItem("D:/pics/cat.jpg", "image");
const BLOB = new Blob(["png"], { type: "image/png" });
const BASE64_OF_BLOB = "cG5n";

function renderEdit(
  item: MediaItem = ITEM,
  threadId: string | null = "thread-1",
  origin: MediaViewerOrigin | null = null,
) {
  const onExit = vi.fn();
  const onClose = vi.fn();
  render(
    <MediaEditMode
      item={item}
      source={{ status: "ready", src: "data:image/png;base64,AAAA" }}
      threadId={threadId}
      origin={origin}
      onExit={onExit}
      onClose={onClose}
    />,
  );
  return { onExit, onClose };
}

function makeDirty(count: number) {
  act(() => fake.setDirty?.(count));
}

function lastReminder() {
  const reminders = useSystemReminderStore.getState().reminders;
  return reminders[reminders.length - 1];
}

beforeEach(() => {
  fake.changes = 0;
  fake.exportPng = () => Promise.resolve(BLOB);
  fake.reset = vi.fn();
  platform.pickSaveFilePath.mockReset();
  platform.invokeCmd.mockReset();
  platform.deliverPathsToChat.mockReset();
  chat.activeThreadId = null;
  useSystemReminderStore.setState({ reminders: [] });
});

describe("MediaEditMode", () => {
  it("没有改动时点放弃修改直接退出，不弹确认", () => {
    const { onExit } = renderEdit();
    fireEvent.click(screen.getByRole("button", { name: "imageEditor.discard" }));
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("imageEditor.discardConfirm.title")).toBeNull();
  });

  it("显示未保存徽标，Esc 有改动时先确认；确认框打开期间暂停编辑器快捷键", () => {
    const { onExit } = renderEdit();
    makeDirty(3);
    expect(screen.getByText("imageEditor.unsavedBadge:3")).toBeInTheDocument();
    act(() => fake.onEscape?.());
    expect(onExit).not.toHaveBeenCalled();
    expect(screen.getByText("imageEditor.discardConfirm.title")).toBeInTheDocument();
    expect(screen.getByText("imageEditor.discardConfirm.body:3")).toBeInTheDocument();
    expect(fake.keyboardEnabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "imageEditor.discardConfirm.continue" }));
    expect(screen.queryByText("imageEditor.discardConfirm.title")).toBeNull();
    expect(onExit).not.toHaveBeenCalled();
  });

  it("有改动时点关闭先确认，选放弃修改后关闭整个查看器", () => {
    const { onExit, onClose } = renderEdit();
    makeDirty(2);
    fireEvent.click(screen.getByRole("button", { name: "mediaViewer.close" }));
    expect(onClose).not.toHaveBeenCalled();
    const dialogButtons = screen.getAllByRole("button", { name: "imageEditor.discard" });
    fireEvent.click(dialogButtons[dialogButtons.length - 1]);
    expect(fake.reset).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onExit).not.toHaveBeenCalled();
  });

  it("另存为…：默认名 原名-标注.png、只给 png 过滤器，写图参数正确，成功后退出编辑", async () => {
    platform.pickSaveFilePath.mockResolvedValue("D:/out/cat-标注.png");
    platform.invokeCmd.mockResolvedValue("D:/out/cat-标注.png");
    const { onExit } = renderEdit();
    makeDirty(1);
    fireEvent.click(screen.getByRole("button", { name: "imageEditor.saveAs" }));
    await waitFor(() => expect(onExit).toHaveBeenCalledTimes(1));
    expect(platform.pickSaveFilePath).toHaveBeenCalledWith({
      defaultPath: "cat-标注.png",
      filters: [{ name: "PNG", extensions: ["png"] }],
    });
    expect(platform.invokeCmd).toHaveBeenCalledWith("media_write_image", {
      base64Png: BASE64_OF_BLOB,
      srcPath: "D:/pics/cat.jpg",
      destPath: "D:/out/cat-标注.png",
      threadId: null,
      fileName: "cat-标注.png",
      scopeToken: "scope-1",
    });
    expect(lastReminder()?.title).toBe("mediaViewer.saved");
  });

  it("另存为…取消时留在编辑态，不写文件", async () => {
    platform.pickSaveFilePath.mockResolvedValue(null);
    const { onExit } = renderEdit();
    fireEvent.click(screen.getByRole("button", { name: "imageEditor.saveAs" }));
    await waitFor(() => expect(platform.pickSaveFilePath).toHaveBeenCalled());
    expect(platform.invokeCmd).not.toHaveBeenCalled();
    expect(onExit).not.toHaveBeenCalled();
  });

  it("确认框里选另存为…，成功后按原意图关闭查看器", async () => {
    platform.pickSaveFilePath.mockResolvedValue("D:/out/x.png");
    platform.invokeCmd.mockResolvedValue("D:/out/x.png");
    const { onClose } = renderEdit();
    makeDirty(1);
    fireEvent.click(screen.getByRole("button", { name: "mediaViewer.close" }));
    const saveButtons = screen.getAllByRole("button", { name: "imageEditor.saveAs" });
    fireEvent.click(saveButtons[saveButtons.length - 1]);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("宿主拒绝覆盖原图时按错误码提示，留在编辑态", async () => {
    platform.pickSaveFilePath.mockResolvedValue("D:/pics/cat.jpg");
    platform.invokeCmd.mockRejectedValue(
      new CommandError({ code: ERROR_CODE.MEDIA_SAVE_SAME_PATH, message: "x", retryable: false }),
    );
    const { onExit } = renderEdit();
    fireEvent.click(screen.getByRole("button", { name: "imageEditor.saveAs" }));
    await waitFor(() => expect(lastReminder()).toBeDefined());
    expect(lastReminder()).toMatchObject({
      tone: "warning",
      title: "mediaViewer.saveFailed",
      message: `mediaViewer.error.${ERROR_CODE.MEDIA_SAVE_SAME_PATH}`,
    });
    expect(onExit).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "imageEditor.saveAs" })).toBeEnabled();
  });

  it("导出失败（AnnotatorExportError）按原因码提示，不弹保存对话框", async () => {
    fake.exportPng = () => Promise.reject(new AnnotatorExportError(EXPORT_ERROR_ENCODE_FAILED));
    const { onExit } = renderEdit();
    fireEvent.click(screen.getByRole("button", { name: "imageEditor.saveAs" }));
    await waitFor(() => expect(lastReminder()).toBeDefined());
    expect(lastReminder()?.message).toBe(`imageEditor.error.${EXPORT_ERROR_ENCODE_FAILED}`);
    expect(platform.pickSaveFilePath).not.toHaveBeenCalled();
    expect(onExit).not.toHaveBeenCalled();
  });

  it("添加到输入框：先按 threadId 写入附件目录，再投递路径，然后关闭查看器", async () => {
    platform.invokeCmd.mockResolvedValue("C:/att/cat-标注.png");
    platform.deliverPathsToChat.mockReturnValue(true);
    const { onClose } = renderEdit();
    fireEvent.click(screen.getByRole("button", { name: "imageEditor.attach" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(platform.invokeCmd).toHaveBeenCalledWith("media_write_image", {
      base64Png: BASE64_OF_BLOB,
      srcPath: null,
      destPath: null,
      threadId: "thread-1",
      fileName: "cat-标注.png",
      scopeToken: "scope-1",
    });
    expect(platform.deliverPathsToChat).toHaveBeenCalledWith(["C:/att/cat-标注.png"]);
    expect(platform.invokeCmd.mock.invocationCallOrder[0]).toBeLessThan(
      platform.deliverPathsToChat.mock.invocationCallOrder[0],
    );
  });

  it("没有可投递的输入框时提示并留在编辑态", async () => {
    platform.invokeCmd.mockResolvedValue("C:/att/a.png");
    platform.deliverPathsToChat.mockReturnValue(false);
    const { onClose } = renderEdit();
    fireEvent.click(screen.getByRole("button", { name: "imageEditor.attach" }));
    await waitFor(() => expect(lastReminder()).toBeDefined());
    expect(lastReminder()).toMatchObject({
      title: "imageEditor.attachFailed",
      message: "imageEditor.error.noComposer",
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("没有路径的内联图：默认名回落到 image-标注.png，srcPath 为 null", async () => {
    platform.pickSaveFilePath.mockResolvedValue("D:/out/image-标注.png");
    platform.invokeCmd.mockResolvedValue("D:/out/image-标注.png");
    renderEdit(srcItem("data:image/png;base64,AAAA", ""));
    fireEvent.click(screen.getByRole("button", { name: "imageEditor.saveAs" }));
    await waitFor(() => expect(platform.invokeCmd).toHaveBeenCalled());
    expect(platform.invokeCmd).toHaveBeenCalledWith(
      "media_write_image",
      expect.objectContaining({ srcPath: null, fileName: "image-标注.png" }),
    );
  });
});
