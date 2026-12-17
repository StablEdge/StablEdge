// @vitest-environment jsdom
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FILE_ATTR, type AttachedFile } from "./chatInput";
import { useComposerHandlers } from "./useComposerHandlers";
import {
  registerWithdrawalCompletion,
  useTurnWithdrawalStore,
} from "../../stores/turnWithdrawalStore";

const invokeCmd = vi.fn(async (..._args: unknown[]) => undefined);
vi.mock("../../platform/invoke", () => ({ invokeCmd: (...args: unknown[]) => invokeCmd(...args) }));

function image(id: string): AttachedFile {
  return { id, name: `${id}.png`, path: `D:/pics/${id}.png` } as AttachedFile;
}

function setup(
  attachedFiles: AttachedFile[],
  liveIds: string[],
  streaming?: { onQueue?: (options: unknown) => void },
  recoverModel?: () => Promise<{ modelKey: string; effort: string | null } | null>,
) {
  const el = document.createElement("div");
  for (const id of liveIds) {
    const chip = document.createElement("span");
    chip.setAttribute(FILE_ATTR, id);
    el.appendChild(chip);
  }
  const sendMessage = vi.fn();
  const { result } = renderHook(() =>
    useComposerHandlers({
      threadId: "t1",
      editableRef: { current: el },
      composingRef: { current: false },
      quotedText: "",
      setQuotedText: vi.fn(),
      setRawText: vi.fn(),
      attachedFiles,
      setAttachedFiles: vi.fn(),
      isStreaming: Boolean(streaming),
      isCopyingFiles: false,
      recoverModel,
      setIsCopyingFiles: vi.fn(),
      sendMessage,
      onQueue: streaming?.onQueue,
      selectedModelKey: "m",
      selectedEffort: null,
      chatMode: "agent" as never,
      enableThinking: false,
      syncFromDom: () => "",
      autocomplete: {} as never,
    }),
  );
  return { result, sendMessage };
}

describe("useComposerHandlers.handleSend", () => {
  it("drops attachments whose chip was deleted from the editor by keyboard", async () => {
    invokeCmd.mockClear();
    const { result, sendMessage } = setup([image("kept"), image("deleted")], ["kept"]);
    await result.current.handleSend();
    const payload = sendMessage.mock.calls[0][0];
    expect(payload.imageAttachments.map((a: { name: string }) => a.name)).toEqual(["kept.png"]);
    expect(invokeCmd).toHaveBeenCalledTimes(1);
    expect(invokeCmd.mock.calls[0][1]).toEqual({ path: "D:/pics/kept.png" });
  });

  it("does not send when every attachment chip was deleted", async () => {
    const { result, sendMessage } = setup([image("deleted")], []);
    await result.current.handleSend();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("queues instead of sending while a turn is streaming", async () => {
    const onQueue = vi.fn();
    const { result, sendMessage } = setup([image("kept")], ["kept"], { onQueue });
    await result.current.handleSend();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(onQueue).toHaveBeenCalledTimes(1);
    expect(onQueue.mock.calls[0][0]).not.toHaveProperty("pluginBindings");
  });

  it("still refuses to send while streaming when no queue is wired", async () => {
    const { result, sendMessage } = setup([image("kept")], ["kept"], {});
    await result.current.handleSend();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("refuses to send while a pasted image has not been saved yet", async () => {
    const pasting = { id: "file-paste", name: "paste-1.png", path: "" } as AttachedFile;
    const onQueue = vi.fn();
    const idle = setup([image("kept"), pasting], ["kept", "file-paste"]);
    await idle.result.current.handleSend();
    expect(idle.sendMessage).not.toHaveBeenCalled();
    const streaming = setup([pasting], ["file-paste"], { onQueue });
    await streaming.result.current.handleSend();
    expect(onQueue).not.toHaveBeenCalled();
  });

  it("refreshes a stale model catalog and sends with the recovered model", async () => {
    const recoverModel = vi.fn(async () => ({ modelKey: "fresh", effort: "high" }));
    const { result, sendMessage } = setup([image("kept")], ["kept"], undefined, recoverModel);
    await result.current.handleSend();
    expect(recoverModel).toHaveBeenCalledOnce();
    expect(sendMessage.mock.calls[0][0]).toMatchObject({
      modelKey: "fresh",
      reasoningEffort: "high",
    });
  });

  it("keeps the draft when the refreshed catalog still has no usable model", async () => {
    const recoverModel = vi.fn(async () => null);
    const { result, sendMessage } = setup([image("kept")], ["kept"], undefined, recoverModel);
    await result.current.handleSend();
    expect(recoverModel).toHaveBeenCalledOnce();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

function enterKey(init: Record<string, unknown> = {}) {
  const { isComposing = false, ...rest } = init;
  return {
    key: "Enter",
    keyCode: 13,
    which: 13,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    preventDefault: vi.fn(),
    nativeEvent: { isComposing },
    ...rest,
  } as unknown as React.KeyboardEvent<HTMLDivElement>;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("useComposerHandlers.handleKeyDown 输入法回车（0065）", () => {
  it("isComposing 为 false 但 keyCode 229 的回车是选词，不发送", async () => {
    const { result, sendMessage } = setup([image("kept")], ["kept"]);
    const event = enterKey({ keyCode: 229, which: 229 });
    result.current.handleKeyDown(event);
    await settle();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("只有 which 是 229 时同样不发送", async () => {
    const { result, sendMessage } = setup([image("kept")], ["kept"]);
    result.current.handleKeyDown(enterKey({ keyCode: 0, which: 229 }));
    await settle();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("普通回车照常发送", async () => {
    const { result, sendMessage } = setup([image("kept")], ["kept"]);
    const event = enterKey();
    result.current.handleKeyDown(event);
    expect(event.preventDefault).toHaveBeenCalled();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  });
});

describe("useComposerHandlers.handleKeyDown Ctrl/⌘+Enter（0046）", () => {
  it("空闲时 Ctrl+Enter 与 Enter 一样直接发送", async () => {
    const { result, sendMessage } = setup([image("kept")], ["kept"]);
    const event = enterKey({ ctrlKey: true });
    result.current.handleKeyDown(event);
    expect(event.preventDefault).toHaveBeenCalled();
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["Ctrl+Enter", { ctrlKey: true }, true],
    ["⌘+Enter", { metaKey: true }, true],
    ["Enter", {}, false],
  ])("生成中 %s 排队，steerNow=%s", async (_label, mods, steerNow) => {
    const onQueue = vi.fn();
    const { result, sendMessage } = setup([image("kept")], ["kept"], { onQueue });
    result.current.handleKeyDown(enterKey(mods));
    await vi.waitFor(() => expect(onQueue).toHaveBeenCalledTimes(1));
    expect(onQueue.mock.calls[0][1]).toBe(steerNow);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("点发送按钮（handleSend）生成中只排队，不插话", async () => {
    const onQueue = vi.fn();
    const { result } = setup([image("kept")], ["kept"], { onQueue });
    await result.current.handleSend();
    expect(onQueue.mock.calls[0][1]).toBe(false);
  });

  it("输入法组字中的 Ctrl+Enter 不发送也不插话", async () => {
    const onQueue = vi.fn();
    const { result } = setup([image("kept")], ["kept"], { onQueue });
    result.current.handleKeyDown(enterKey({ ctrlKey: true, keyCode: 229, which: 229 }));
    result.current.handleKeyDown(enterKey({ ctrlKey: true, isComposing: true }));
    await settle();
    expect(onQueue).not.toHaveBeenCalled();
  });
});

describe("useComposerHandlers.handleSend 遇到进行中的撤回", () => {
  function startWithdrawal(): { resolve: () => void; reject: () => void } {
    let resolve: () => void = () => {};
    let reject: () => void = () => {};
    const completion = new Promise<void>((ok, fail) => {
      resolve = ok;
      reject = () => fail(new Error("Host 未确认流已停止"));
    });
    completion.catch(() => {});
    useTurnWithdrawalStore.getState().mark("t1", { turnId: "u1", cutSeqNo: 1 });
    registerWithdrawalCompletion("t1", completion);
    return {
      resolve: () => {
        useTurnWithdrawalStore.getState().clear("t1");
        resolve();
      },
      reject: () => {
        useTurnWithdrawalStore.getState().clear("t1");
        reject();
      },
    };
  }

  it("撤回成功后直接发出，不因被撤回的那轮仍在流式而排队", async () => {
    const withdrawal = startWithdrawal();
    const onQueue = vi.fn();
    const { result, sendMessage } = setup([image("kept")], ["kept"], { onQueue });
    const sending = result.current.handleSend();
    await Promise.resolve();
    expect(sendMessage).not.toHaveBeenCalled();
    withdrawal.resolve();
    await sending;
    expect(onQueue).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("撤回失败（那一轮已恢复）时不发出，避免重复", async () => {
    const withdrawal = startWithdrawal();
    const { result, sendMessage } = setup([image("kept")], ["kept"]);
    const sending = result.current.handleSend();
    withdrawal.reject();
    await sending;
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("等待期间重复发送只发一次", async () => {
    const withdrawal = startWithdrawal();
    const { result, sendMessage } = setup([image("kept")], ["kept"]);
    const first = result.current.handleSend();
    const second = result.current.handleSend();
    withdrawal.resolve();
    await Promise.all([first, second]);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});
