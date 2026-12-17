import { act, render } from "@testing-library/react";
import { useCallback, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSkillChip,
  SKILL_ATTR,
  serializeEditable,
  type AttachedFile,
} from "../../../components/Chat/chatInput";
import { STORAGE_KEY } from "../../../platform/storage";
import { scopedLocalStorage } from "../../../platform/scopedStorage";
import { installAccountScopeToken } from "../../../platform/accountScope";
import { readComposerSnapshot, useComposerDraftStore } from "./composerDraftStore";
import {
  moveComposerDraft,
  readComposerDraft,
  readComposerDraftEntry,
  writeComposerDraft,
} from "./composerDraftStorage";
import {
  COMPOSER_DRAFT_FLUSH_EVENT,
  COMPOSER_DRAFT_MAX_CHARS,
  COMPOSER_DRAFT_MAX_ENTRIES,
  COMPOSER_DRAFT_SAVE_DEBOUNCE_MS,
  NEW_THREAD_DRAFT_KEY,
} from "./constants";
import { useComposerDraftPersistence } from "./useComposerDraftPersistence";

let lastFiles: AttachedFile[] = [];
let lastQuote = "";
let setQuote: (quote: string) => void = () => undefined;

function Harness({ threadId, enabled = true }: { threadId: string | null; enabled?: boolean }) {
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
    enabled,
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

/** 直接写存储，模拟旧版本或损坏的条目。 */
function writeRawDrafts(map: Record<string, unknown>) {
  scopedLocalStorage.setItem(STORAGE_KEY.SE_COMPOSER_DRAFTS_V1, JSON.stringify(map));
}

function typeInto(el: HTMLElement, text: string) {
  el.textContent = text;
  act(() => {
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("useComposerDraftPersistence", () => {
  beforeEach(() => {
    localStorage.clear();
    useComposerDraftStore.setState({ byKey: {} });
    vi.useFakeTimers();
    lastFiles = [];
    lastQuote = "";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("停顿后才落盘，重开同一对话时还原", () => {
    const first = render(<Harness threadId="t1" />);
    typeInto(first.getByTestId("editable"), "写到一半");
    expect(readComposerDraft("t1")).toBe("");
    act(() => vi.advanceTimersByTime(COMPOSER_DRAFT_SAVE_DEBOUNCE_MS));
    expect(readComposerDraft("t1")).toBe("写到一半");
    first.unmount();

    const second = render(<Harness threadId="t1" />);
    expect(second.getByTestId("editable").textContent).toBe("写到一半");
  });

  it("防抖期间退出（pagehide）也会立即写入", () => {
    const view = render(<Harness threadId="t1" />);
    typeInto(view.getByTestId("editable"), "马上要退出");
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(readComposerDraft("t1")).toBe("马上要退出");
  });

  it("清空（发送）后立即删除草稿，不会被还原", () => {
    writeComposerDraft("t1", "旧草稿");
    const view = render(<Harness threadId="t1" />);
    const el = view.getByTestId("editable");
    expect(el.textContent).toBe("旧草稿");
    typeInto(el, "");
    expect(readComposerDraft("t1")).toBe("");
    view.unmount();
    expect(render(<Harness threadId="t1" />).getAllByTestId("editable")[0].textContent).toBe("");
  });

  it("按对话隔离，新对话用单独的键", () => {
    writeComposerDraft("t1", "对话一");
    const view = render(<Harness threadId={null} />);
    expect(view.getByTestId("editable").textContent).toBe("");
    typeInto(view.getByTestId("editable"), "新对话");
    view.unmount();
    expect(readComposerDraft("t1")).toBe("对话一");
    expect(render(<Harness threadId={null} />).getByTestId("editable").textContent).toBe("新对话");
  });

  it("还原文件 chip 与附件；未存盘的粘贴图被丢弃", () => {
    writeComposerDraft("t1", "看 <file:f1|a.txt|D:/a.txt> 和 <file:f2|p.png|>");
    render(<Harness threadId="t1" />);
    expect(lastFiles.map((f) => f.id)).toEqual(["f1"]);
  });

  it("技能 chip 随草稿落盘，重开对话时还原成 chip", () => {
    const first = render(<Harness threadId="t1" />);
    const el = first.getByTestId("editable");
    el.append("用 ", createSkillChip("pdf"), " 看");
    act(() => {
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => vi.advanceTimersByTime(COMPOSER_DRAFT_SAVE_DEBOUNCE_MS));
    expect(readComposerDraftEntry("t1").hints).toEqual({ skills: ["pdf"] });
    first.unmount();

    const second = render(<Harness threadId="t1" />);
    expect(second.getByTestId("editable").querySelector(`[${SKILL_ATTR}="pdf"]`)).not.toBeNull();
  });

  it("旧版草稿（没有 hints）照旧还原，#技能 保持纯文本", () => {
    writeRawDrafts({ t1: { text: "用 #pdf 看", updatedAt: 1 } });
    const view = render(<Harness threadId="t1" />);
    const el = view.getByTestId("editable");
    expect(el.textContent).toBe("用 #pdf 看");
    expect(el.querySelector(`[${SKILL_ATTR}]`)).toBeNull();
  });

  it("hints 字段损坏时忽略它，正文照常还原", () => {
    writeRawDrafts({ t1: { text: "#pdf", updatedAt: 1, hints: "bad" } });
    expect(readComposerDraftEntry("t1")).toEqual({ text: "#pdf" });
  });

  it("只读（未启用）时不读不写", () => {
    writeComposerDraft("t1", "别动");
    const view = render(<Harness threadId="t1" enabled={false} />);
    expect(view.getByTestId("editable").textContent).toBe("");
    view.unmount();
    expect(readComposerDraft("t1")).toBe("别动");
  });

  it("草稿被插件发成真实对话：防抖中的字先落盘再搬到新对话下，切过去后还在，草稿页清空", () => {
    const view = render(<Harness threadId={null} />);
    typeInto(view.getByTestId("editable"), "还没发出去的字");
    expect(readComposerDraft(NEW_THREAD_DRAFT_KEY)).toBe("");

    act(() => {
      window.dispatchEvent(new Event(COMPOSER_DRAFT_FLUSH_EVENT));
    });
    expect(readComposerDraft(NEW_THREAD_DRAFT_KEY)).toBe("还没发出去的字");
    moveComposerDraft(NEW_THREAD_DRAFT_KEY, "t-new");
    view.rerender(<Harness threadId="t-new" />);
    act(() => vi.advanceTimersByTime(COMPOSER_DRAFT_SAVE_DEBOUNCE_MS));

    expect(view.getByTestId("editable").textContent).toBe("还没发出去的字");
    expect(readComposerDraft("t-new")).toBe("还没发出去的字");
    expect(readComposerDraft(NEW_THREAD_DRAFT_KEY)).toBe("");
    view.unmount();
    expect(render(<Harness threadId={null} />).getByTestId("editable").textContent).toBe("");
  });

  it("moveComposerDraft 连 chip 一起整条搬；目标已有草稿或来源为空时什么都不动", () => {
    const hints = { skills: ["weekly-report"] };
    writeComposerDraft(NEW_THREAD_DRAFT_KEY, { text: "用 #weekly-report 写", hints });
    writeComposerDraft("t-busy", "这条对话自己的草稿");

    moveComposerDraft(NEW_THREAD_DRAFT_KEY, "t-busy");
    expect(readComposerDraft("t-busy")).toBe("这条对话自己的草稿");
    expect(readComposerDraft(NEW_THREAD_DRAFT_KEY)).toBe("用 #weekly-report 写");

    moveComposerDraft(NEW_THREAD_DRAFT_KEY, "t-new");
    expect(readComposerDraftEntry("t-new")).toEqual({ text: "用 #weekly-report 写", hints });
    expect(readComposerDraft(NEW_THREAD_DRAFT_KEY)).toBe("");

    moveComposerDraft(NEW_THREAD_DRAFT_KEY, "t-empty");
    expect(readComposerDraft("t-empty")).toBe("");
  });

  it("超过条数上限时淘汰最久未改的", () => {
    for (let i = 0; i <= COMPOSER_DRAFT_MAX_ENTRIES; i += 1) {
      writeComposerDraft(`t${i}`, `draft ${i}`, i);
    }
    expect(readComposerDraft("t0")).toBe("");
    expect(readComposerDraft(`t${COMPOSER_DRAFT_MAX_ENTRIES}`)).toBe(
      `draft ${COMPOSER_DRAFT_MAX_ENTRIES}`,
    );
  });
});

/** 后台标签因保活上限被卸载、再切回来：草稿从内存里的 composerDraftStore 还原。 */
describe("输入框草稿的内存副本", () => {
  beforeEach(() => {
    localStorage.clear();
    useComposerDraftStore.setState({ byKey: {} });
    vi.useFakeTimers();
    lastFiles = [];
    lastQuote = "";
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("每次输入立即记下，不等防抖；卸载后即使落盘草稿没了也能还原正文和引用", () => {
    const first = render(<Harness threadId="t1" />);
    typeInto(first.getByTestId("editable"), "写到一半");
    act(() => setQuote("引用的一段"));
    expect(readComposerSnapshot("t1")).toEqual({ text: "写到一半", quotedText: "引用的一段" });
    first.unmount();
    localStorage.clear();

    const second = render(<Harness threadId="t1" />);
    expect(second.getByTestId("editable").textContent).toBe("写到一半");
    expect(lastQuote).toBe("引用的一段");
  });

  it("只有引用、没有正文时也记下并还原", () => {
    const first = render(<Harness threadId="t1" />);
    act(() => setQuote("只引用"));
    first.unmount();

    const second = render(<Harness threadId="t1" />);
    expect(second.getByTestId("editable").textContent).toBe("");
    expect(lastQuote).toBe("只引用");
  });

  it("超过落盘字符上限的长草稿不落盘，但卸载再挂载仍能从内存还原", () => {
    const long = "长".repeat(COMPOSER_DRAFT_MAX_CHARS + 1);
    const first = render(<Harness threadId="t1" />);
    typeInto(first.getByTestId("editable"), long);
    first.unmount();
    expect(readComposerDraft("t1")).toBe("");

    expect(render(<Harness threadId="t1" />).getByTestId("editable").textContent).toBe(long);
  });

  it("正文和引用都清空（发送）后内存副本一并删掉，重新挂载不会还原", () => {
    const first = render(<Harness threadId="t1" />);
    const el = first.getByTestId("editable");
    typeInto(el, "要发出去的");
    act(() => setQuote("带上的引用"));
    typeInto(el, "");
    act(() => setQuote(""));
    expect(readComposerSnapshot("t1")).toBeUndefined();
    first.unmount();

    expect(render(<Harness threadId="t1" />).getByTestId("editable").textContent).toBe("");
    expect(lastQuote).toBe("");
  });

  it("技能 chip 的 hints 一并记下，卸载再挂载还原成 chip", () => {
    const first = render(<Harness threadId="t1" />);
    const el = first.getByTestId("editable");
    el.append("用 ", createSkillChip("pdf"), " 看");
    act(() => {
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(readComposerSnapshot("t1")?.hints).toEqual({ skills: ["pdf"] });
    first.unmount();
    localStorage.clear();

    const second = render(<Harness threadId="t1" />);
    expect(second.getByTestId("editable").querySelector(`[${SKILL_ATTR}="pdf"]`)).not.toBeNull();
  });

  it("moveComposerDraft 同时挪走内存副本，新对话输入框不会把挪走的字还原回来", () => {
    const view = render(<Harness threadId={null} />);
    typeInto(view.getByTestId("editable"), "挪到新对话");
    view.unmount();

    moveComposerDraft(NEW_THREAD_DRAFT_KEY, "t-new");

    expect(readComposerSnapshot(NEW_THREAD_DRAFT_KEY)).toBeUndefined();
    expect(readComposerSnapshot("t-new")?.text).toBe("挪到新对话");
    expect(render(<Harness threadId={null} />).getByTestId("editable").textContent).toBe("");
  });

  it("只读（未启用）时不写内存副本", () => {
    const view = render(<Harness threadId="t1" enabled={false} />);
    typeInto(view.getByTestId("editable"), "只读输入");
    expect(readComposerSnapshot("t1")).toBeUndefined();
  });

  it("切换账号后读不到上一个账号的内存草稿", () => {
    const scope = {
      authTenantId: "tenant-a",
      principalKey: "p_test",
      storageTenantKey: "tenant-a",
      storageUserKey: "p_test",
    };
    installAccountScopeToken({ ...scope, generation: 1 });
    const first = render(<Harness threadId="t1" />);
    typeInto(first.getByTestId("editable"), "账号一的草稿");
    first.unmount();
    expect(readComposerSnapshot("t1")?.text).toBe("账号一的草稿");

    installAccountScopeToken({ ...scope, generation: 2 });
    expect(readComposerSnapshot("t1")).toBeUndefined();
  });
});
