/**
 * 草稿落盘补强（Q-286-3）：引用随草稿落盘、重启后还原；还原的图片附件补回缩略图；
 * 立即落盘事件按编辑区当前内容写；删对话时草稿一并删掉。
 */
import { act, render } from "@testing-library/react";
import { useCallback, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FILE_ATTR,
  serializeEditable,
  type AttachedFile,
} from "../../../components/Chat/chatInput";
import { CMD } from "../../../platform/commands";
import { readComposerSnapshot, useComposerDraftStore } from "./composerDraftStore";
import {
  forgetComposerDraft,
  readComposerDraft,
  readComposerDraftEntry,
  writeComposerDraft,
} from "./composerDraftStorage";
import { COMPOSER_DRAFT_FLUSH_EVENT, COMPOSER_DRAFT_SAVE_DEBOUNCE_MS } from "./constants";
import { useComposerDraftPersistence } from "./useComposerDraftPersistence";

const invokeCmdMock = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({ invokeCmd: invokeCmdMock }));

const THUMB = "data:image/png;base64,AAAA";
const INPUT_IMAGE = "C:/conv/t1/in/tf-1.png";
const OUTSIDE_IMAGE = "D:/pics/photo.png";

let lastFiles: AttachedFile[] = [];
let lastQuote = "";
let setQuote: (quote: string) => void = () => undefined;

function Harness({ threadId }: { threadId: string }) {
  const editableRef = useRef<HTMLDivElement | null>(null);
  const [rawText, setRawText] = useState("");
  const [quotedText, setQuotedText] = useState("");
  const [files, setAttachedFiles] = useState<AttachedFile[]>([]);
  lastFiles = files;
  lastQuote = quotedText;
  setQuote = setQuotedText;
  const syncFromDom = useCallback(() => {
    const text = editableRef.current ? serializeEditable(editableRef.current) : "";
    setRawText(text);
    return text;
  }, []);
  useComposerDraftPersistence({
    enabled: true,
    threadId,
    editableRef,
    rawText,
    quotedText,
    setQuotedText,
    setAttachedFiles,
    syncFromDom,
  });
  return <div ref={editableRef} data-testid="editable" contentEditable onInput={syncFromDom} />;
}

function typeInto(el: HTMLElement, text: string) {
  el.textContent = text;
  act(() => {
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** 等缩略图请求与随后的 setState 跑完（假计时器不影响微任务）。 */
async function settleThumbnails() {
  await act(async () => {
    for (let i = 0; i < 3; i += 1) await Promise.resolve();
  });
}

/** 模拟重启：内存副本没了，只剩落盘草稿。 */
function restart() {
  useComposerDraftStore.setState({ byKey: {} });
}

describe("草稿落盘补强", () => {
  beforeEach(() => {
    localStorage.clear();
    restart();
    invokeCmdMock.mockReset();
    vi.useFakeTimers();
    lastFiles = [];
    lastQuote = "";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("引用随草稿落盘，重启后连同正文一起还原", () => {
    const first = render(<Harness threadId="t1" />);
    act(() => setQuote("被引用的一段"));
    typeInto(first.getByTestId("editable"), "接着写");
    act(() => vi.advanceTimersByTime(COMPOSER_DRAFT_SAVE_DEBOUNCE_MS));
    expect(readComposerDraftEntry("t1")).toEqual({ text: "接着写", quotedText: "被引用的一段" });
    first.unmount();
    restart();

    const second = render(<Harness threadId="t1" />);
    expect(second.getByTestId("editable").textContent).toBe("接着写");
    expect(lastQuote).toBe("被引用的一段");
  });

  it("只有引用也落盘；正文和引用都清空才删", () => {
    writeComposerDraft("t1", { text: "", quotedText: "只有引用" });
    expect(readComposerDraftEntry("t1")).toEqual({ text: "", quotedText: "只有引用" });
    writeComposerDraft("t1", { text: "", quotedText: " " });
    expect(readComposerDraft("t1")).toBe("");
  });

  it("还原时只给对话输入目录里的图片补缩略图，chip 换成图片样式", async () => {
    invokeCmdMock.mockResolvedValue({ thumbnail_data_url: THUMB });
    writeComposerDraft(
      "t1",
      `看 <file:f1|shot.png|${INPUT_IMAGE}> 和 <file:f2|photo.png|${OUTSIDE_IMAGE}>`,
    );
    const view = render(<Harness threadId="t1" />);
    await settleThumbnails();

    expect(invokeCmdMock).toHaveBeenCalledTimes(1);
    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.FS_READ_IMAGE_THUMBNAIL, { path: INPUT_IMAGE });
    const chip = view.getByTestId("editable").querySelector(`[${FILE_ATTR}="f1"] img`);
    expect(chip?.getAttribute("src")).toBe(THUMB);
    expect(lastFiles.find((file) => file.id === "f1")?.thumbnailUrl).toBe(THUMB);
    expect(lastFiles.find((file) => file.id === "f2")?.thumbnailUrl).toBeUndefined();
  });

  it("读不到缩略图时保持文件 chip", async () => {
    invokeCmdMock.mockRejectedValue(new Error("gone"));
    writeComposerDraft("t1", `<file:f1|shot.png|${INPUT_IMAGE}>`);
    const view = render(<Harness threadId="t1" />);
    await settleThumbnails();
    expect(view.getByTestId("editable").querySelector(`[${FILE_ATTR}="f1"] img`)).toBeNull();
    expect(lastFiles.map((file) => file.id)).toEqual(["f1"]);
  });

  it("立即落盘事件按编辑区当前内容写，不依赖还在防抖中的那一份", () => {
    const view = render(<Harness threadId="t1" />);
    const el = view.getByTestId("editable");
    typeInto(el, "第一版");
    act(() => vi.advanceTimersByTime(COMPOSER_DRAFT_SAVE_DEBOUNCE_MS));
    // 像粘贴附件落盘那样只改 DOM、还没触发 input：防抖里没有待写内容。
    el.textContent = "第二版";
    act(() => {
      window.dispatchEvent(new Event(COMPOSER_DRAFT_FLUSH_EVENT));
    });
    expect(readComposerDraft("t1")).toBe("第二版");
  });

  it("删对话时落盘草稿与内存副本一起删掉", () => {
    const view = render(<Harness threadId="t1" />);
    typeInto(view.getByTestId("editable"), "要被删掉");
    act(() => vi.advanceTimersByTime(COMPOSER_DRAFT_SAVE_DEBOUNCE_MS));
    view.unmount();
    forgetComposerDraft("t1");
    expect(readComposerDraft("t1")).toBe("");
    expect(readComposerSnapshot("t1")).toBeUndefined();
  });
});
