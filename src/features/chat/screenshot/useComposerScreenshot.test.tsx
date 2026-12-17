import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachedFile } from "../../../components/Chat/chatInput";

vi.mock("../../../platform/screenshot", () => ({
  isScreenshotSupported: () => true,
  listenScreenshotEvent: vi.fn(async () => () => undefined),
  screenshotSettingsGet: vi.fn(),
}));
const saved = vi.hoisted(() => ({
  saveScreenshotAttachment: vi.fn(),
}));
vi.mock("./saveScreenshotAttachment", () => saved);

import { enqueueScreenshot, resetScreenshotInboxForTest } from "./screenshotInbox";
import { useComposerScreenshot } from "./useComposerScreenshot";

const FILE: AttachedFile = { id: "att-1", name: "shot.png", path: "/a/shot.png", size: 3 };

function setup(canSend: boolean) {
  const send = vi.fn();
  const editable = document.createElement("div");
  editable.contentEditable = "true";
  document.body.appendChild(editable);
  // jsdom 不排版：手动让输入框算「看得见」。
  editable.getClientRects = () => [{}] as unknown as DOMRectList;
  const hook = renderHook(() => {
    const [attachedFiles, setAttachedFiles] = useState<AttachedFile[]>([]);
    const control = useComposerScreenshot({
      enabled: true,
      composer: {
        threadId: "t1",
        editableRef: { current: editable },
        syncFromDom: vi.fn(),
        canSend,
        send,
      },
      attachments: { attachedFiles, setAttachedFiles, isCopyingFiles: false },
    });
    return { control, attachedFiles };
  });
  return { hook, send, editable };
}

beforeEach(() => {
  saved.saveScreenshotAttachment.mockResolvedValue(FILE);
});

afterEach(() => {
  resetScreenshotInboxForTest();
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

describe("useComposerScreenshot", () => {
  it("结果落盘后放进输入框，关闭自动发送时不发送", async () => {
    const { hook, send, editable } = setup(true);
    await act(async () => {
      enqueueScreenshot({
        bytes: new Uint8Array([1, 2, 3]),
        autoSend: false,
        receivedAt: Date.now(),
      });
    });
    expect(hook.result.current.attachedFiles).toEqual([FILE]);
    expect(editable.querySelector("[data-file-path]")).not.toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(hook.result.current.control).toBeTypeOf("function");
  });

  it("自动发送：图片有路径后发送一次", async () => {
    const { send } = setup(true);
    await act(async () => {
      enqueueScreenshot({ bytes: new Uint8Array([1]), autoSend: true, receivedAt: Date.now() });
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("自动发送但发送被挡住：只放进输入框", async () => {
    const { hook, send } = setup(false);
    await act(async () => {
      enqueueScreenshot({ bytes: new Uint8Array([1]), autoSend: true, receivedAt: Date.now() });
    });
    expect(hook.result.current.attachedFiles).toEqual([FILE]);
    expect(send).not.toHaveBeenCalled();
  });
});
