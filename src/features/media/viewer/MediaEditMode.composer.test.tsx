/**
 * MediaEditMode 按来源区分的两个出口：输入框 chip 来源的「确定修改」（原位替换），
 * 以及没有所在对话时「插入对话」的落点。其余编辑态行为见 MediaEditMode.test.tsx。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  registerComposerImageTarget,
  type ComposerImageTarget,
} from "../../../platform/composerImageTargets";
import { useSystemReminderStore } from "../../system-reminders";
import { MediaEditMode } from "./MediaEditMode";
import { pathItem } from "./mediaSource";
import { MEDIA_TIP_Z_CLASS } from "./mediaViewerConstants";
import type { MediaViewerOrigin } from "./mediaViewerTypes";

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
  function ImageAnnotator(props: { ref?: import("react").Ref<Handle> }) {
    useImperativeHandle(props.ref, () => ({
      exportPng: () => Promise.resolve(new Blob(["png"], { type: "image/png" })),
      hasChanges: () => false,
      reset: () => {},
    }));
    return <div data-testid="fake-annotator" />;
  }
  return { ImageAnnotator };
});

const ITEM = pathItem("D:/pics/cat.jpg", "image");
const BLOB_SIZE = new Blob(["png"]).size;
const BASE64_OF_BLOB = "cG5n";
const COMPOSER_ORIGIN: MediaViewerOrigin = { kind: "composer", chipId: "chip-1" };

function renderEdit(origin: MediaViewerOrigin | null = null) {
  const onClose = vi.fn();
  render(
    <MediaEditMode
      item={ITEM}
      source={{ status: "ready", src: "data:image/png;base64,AAAA" }}
      threadId={null}
      origin={origin}
      onExit={vi.fn()}
      onClose={onClose}
    />,
  );
  return { onClose };
}

/** 轻提示（HoverTip，不是原生 title）：聚焦即出现，文字是补充说明，层级压在查看器之上。 */
async function expectHint(button: HTMLElement, hint: string) {
  expect(button).not.toHaveAttribute("title");
  fireEvent.focus(button);
  const tip = await screen.findByRole("tooltip");
  expect(tip).toHaveTextContent(hint);
  expect(tip).toHaveClass(MEDIA_TIP_Z_CLASS);
  expect(tip.style.zIndex).toBe("");
  fireEvent.blur(button);
}

function lastReminder() {
  const reminders = useSystemReminderStore.getState().reminders;
  return reminders[reminders.length - 1];
}

/** 登记一个含 chip-1 的输入框；返回目标和注销函数。 */
function registerComposer(threadId: string | null = "thread-c") {
  const state = { owned: true };
  const target: ComposerImageTarget = {
    threadId: () => threadId,
    owns: (chipId) => state.owned && chipId === "chip-1",
    replace: vi.fn(),
  };
  const unregister = registerComposerImageTarget(target);
  return { target, state, unregister };
}

beforeEach(() => {
  platform.pickSaveFilePath.mockReset();
  platform.invokeCmd.mockReset();
  platform.deliverPathsToChat.mockReset();
  chat.activeThreadId = null;
  useSystemReminderStore.setState({ reminders: [] });
});

describe("MediaEditMode 按来源区分出口", () => {
  it("没有 threadId 时插入对话按当前对话写入；没有来源 chip 时不显示确定修改", async () => {
    chat.activeThreadId = "thread-active";
    platform.invokeCmd.mockResolvedValue("C:/att/cat-标注.png");
    platform.deliverPathsToChat.mockReturnValue(true);
    const { onClose } = renderEdit();
    expect(screen.queryByRole("button", { name: "imageEditor.apply" })).toBeNull();
    const attach = screen.getByRole("button", { name: "imageEditor.attach" });
    await expectHint(attach, "imageEditor.attachHint");
    fireEvent.click(attach);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(platform.invokeCmd).toHaveBeenCalledWith(
      "media_write_image",
      expect.objectContaining({ threadId: "thread-active", destPath: null }),
    );
  });

  it("连当前对话也没有（新对话草稿）时写进草稿附件目录", async () => {
    platform.invokeCmd.mockResolvedValue({ id: "tf-1", stored_path: "C:/draft/cat-标注.png" });
    platform.deliverPathsToChat.mockReturnValue(true);
    const { onClose } = renderEdit();
    fireEvent.click(screen.getByRole("button", { name: "imageEditor.attach" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(platform.invokeCmd).toHaveBeenCalledWith("chat_attachment_save_paste", {
      base64Data: BASE64_OF_BLOB,
      fileName: "cat-标注.png",
      threadId: "",
      scopeToken: "scope-1",
    });
    expect(platform.deliverPathsToChat).toHaveBeenCalledWith(["C:/draft/cat-标注.png"]);
  });

  it("输入框来源：确定修改是主按钮，写进输入框所在对话后原位替换 chip", async () => {
    const originalCreate = URL.createObjectURL;
    URL.createObjectURL = vi.fn(() => "blob:edited");
    const { target, unregister } = registerComposer("thread-c");
    platform.invokeCmd.mockResolvedValue("C:/att/cat-标注.png");
    try {
      const { onClose } = renderEdit(COMPOSER_ORIGIN);
      const apply = screen.getByRole("button", { name: "imageEditor.apply" });
      await expectHint(apply, "imageEditor.applyHint");
      expect(screen.getByRole("button", { name: "imageEditor.attach" })).toBeInTheDocument();
      fireEvent.click(apply);
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(platform.invokeCmd).toHaveBeenCalledWith(
        "media_write_image",
        expect.objectContaining({ threadId: "thread-c", fileName: "cat-标注.png" }),
      );
      expect(target.replace).toHaveBeenCalledWith("chip-1", {
        path: "C:/att/cat-标注.png",
        name: "cat-标注.png",
        size: BLOB_SIZE,
        thumbnailUrl: "blob:edited",
      });
      expect(platform.deliverPathsToChat).not.toHaveBeenCalled();
    } finally {
      unregister();
      URL.createObjectURL = originalCreate;
    }
  });

  it("编辑中途原图 chip 被删：确定修改提示原图已不在，留在编辑态", async () => {
    const { target, state, unregister } = registerComposer();
    try {
      const { onClose } = renderEdit(COMPOSER_ORIGIN);
      state.owned = false;
      fireEvent.click(screen.getByRole("button", { name: "imageEditor.apply" }));
      await waitFor(() => expect(lastReminder()).toBeDefined());
      expect(lastReminder()).toMatchObject({
        title: "imageEditor.applyFailed",
        message: "imageEditor.error.chipGone",
      });
      expect(target.replace).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  it("来源 chip 已不在任何输入框里时不显示确定修改", () => {
    renderEdit(COMPOSER_ORIGIN);
    expect(screen.queryByRole("button", { name: "imageEditor.apply" })).toBeNull();
    expect(screen.getByRole("button", { name: "imageEditor.attach" })).toBeInTheDocument();
  });
});
