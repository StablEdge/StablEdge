import type React from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
  createFileChip,
  createMentionChip,
  createSkillChip,
  FILE_CLOSE_ATTR,
} from "../../../components/Chat/chatInput/chipFactory";
import {
  FILE_ATTR,
  MENTION_ATTR,
  SKILL_ATTR,
  serializeEditable,
} from "../../../components/Chat/chatInput/serializeEditable";
import { handleComposerCopy, pasteComposerClipboard } from "./composerClipboard";
import { COMPOSER_CLIPBOARD_HINTS_MIME, COMPOSER_CLIPBOARD_MIME } from "./constants";

function editable() {
  const el = document.createElement("div");
  el.contentEditable = "true";
  document.body.append(el);
  return el;
}

function fakeEvent(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  let prevented = false;
  const event = {
    clipboardData: {
      getData: (type: string) => data.get(type) ?? "",
      setData: (type: string, value: string) => data.set(type, value),
    },
    preventDefault: () => {
      prevented = true;
    },
  } as unknown as React.ClipboardEvent;
  return { event, data, prevented: () => prevented };
}

function selectContents(node: Node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

function placeCaretAtEnd(el: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
}

const FILE = { id: "f1", name: "report.pdf", size: 1, path: "D:/docs/report.pdf" };

/** jsdom 不把 contentEditable 属性反射到 attribute，浏览器里会；这里手动补上。 */
function fileChip() {
  const chip = createFileChip(FILE);
  chip.setAttribute("contenteditable", "false");
  return chip;
}

afterEach(() => {
  document.body.innerHTML = "";
  window.getSelection()?.removeAllRanges();
});

describe("handleComposerCopy", () => {
  it("选区含 chip：写入 marker 原文和可读文本，不带关闭按钮的 ×", () => {
    const el = editable();
    el.append("看 ", fileChip(), " 这个");
    selectContents(el);
    const { event, data, prevented } = fakeEvent();
    expect(handleComposerCopy(event, el, false)).toBe(false);
    expect(prevented()).toBe(true);
    expect(data.get(COMPOSER_CLIPBOARD_MIME)).toBe(serializeEditable(el));
    expect(data.get("text/plain")).toBe("看 report.pdf 这个");
  });

  it("纯文字选区交给浏览器默认复制", () => {
    const el = editable();
    el.append("只有文字");
    selectContents(el);
    const { event, data, prevented } = fakeEvent();
    expect(handleComposerCopy(event, el, false)).toBe(false);
    expect(prevented()).toBe(false);
    expect(data.size).toBe(0);
  });

  it("剪切会删掉选区并报告内容改动", () => {
    const el = editable();
    el.append("a ", fileChip(), " b");
    selectContents(el);
    const { event } = fakeEvent();
    expect(handleComposerCopy(event, el, true)).toBe(true);
    expect(el.querySelector(`[${FILE_ATTR}]`)).toBeNull();
  });
});

describe("pasteComposerClipboard", () => {
  it("没有本应用格式时返回 null，不拦截", () => {
    const el = editable();
    const { event, prevented } = fakeEvent({ "text/plain": "x" });
    expect(pasteComposerClipboard(event, el)).toBeNull();
    expect(prevented()).toBe(false);
  });

  it("复制再粘贴还原为文件 chip，并换成新的附件 id", () => {
    const source = editable();
    source.append("看 ", fileChip());
    selectContents(source);
    const copy = fakeEvent();
    handleComposerCopy(copy.event, source, false);

    const target = editable();
    target.append("前缀 ");
    placeCaretAtEnd(target);
    const paste = fakeEvent(Object.fromEntries(copy.data));
    const files = pasteComposerClipboard(paste.event, target);

    expect(paste.prevented()).toBe(true);
    expect(files).toHaveLength(1);
    expect(files![0]).toMatchObject({ name: "report.pdf", path: "D:/docs/report.pdf" });
    expect(files![0].id).not.toBe("f1");
    const chip = target.querySelector(`[${FILE_ATTR}]`)!;
    expect(chip.getAttribute(FILE_ATTR)).toBe(files![0].id);
    expect(chip.querySelector(`[${FILE_CLOSE_ATTR}]`)?.getAttribute(FILE_CLOSE_ATTR)).toBe(
      files![0].id,
    );
    expect(chip.hasAttribute("data-fresh")).toBe(false);
    expect(target.textContent?.startsWith("前缀 看 ")).toBe(true);
  });

  it("复制时是技能 / 提及 chip 的，粘贴后仍是 chip", () => {
    const source = editable();
    const skill = createSkillChip("pdf");
    skill.setAttribute("contenteditable", "false");
    const mention = createMentionChip("alice", "Alice");
    mention.setAttribute("contenteditable", "false");
    source.append("用 ", skill, " 问 ", mention, " 看看");
    selectContents(source);
    const copy = fakeEvent();
    handleComposerCopy(copy.event, source, false);
    expect(JSON.parse(copy.data.get(COMPOSER_CLIPBOARD_HINTS_MIME)!)).toEqual({
      skills: ["pdf"],
      mentions: ["alice"],
    });

    const target = editable();
    placeCaretAtEnd(target);
    pasteComposerClipboard(fakeEvent(Object.fromEntries(copy.data)).event, target);
    expect(target.querySelector(`[${SKILL_ATTR}="pdf"]`)).not.toBeNull();
    expect(target.querySelector(`[${MENTION_ATTR}="alice"]`)).not.toBeNull();
  });

  it("hints 不是合法 JSON 时当作没有，#技能 保持纯文本", () => {
    const el = editable();
    placeCaretAtEnd(el);
    const { event } = fakeEvent({
      [COMPOSER_CLIPBOARD_MIME]: "#pdf",
      [COMPOSER_CLIPBOARD_HINTS_MIME]: "{oops",
    });
    expect(pasteComposerClipboard(event, el)).toEqual([]);
    expect(el.querySelector(`[${SKILL_ATTR}]`)).toBeNull();
    expect(el.textContent).toContain("#pdf");
  });

  it("只有 marker 原文、没有 hints 时 #技能 / @提及 粘贴后保持纯文本", () => {
    const el = editable();
    placeCaretAtEnd(el);
    const { event } = fakeEvent({ [COMPOSER_CLIPBOARD_MIME]: "#pdf @alice" });
    expect(pasteComposerClipboard(event, el)).toEqual([]);
    expect(el.querySelector('[contenteditable="false"]')).toBeNull();
    expect(el.textContent).toContain("#pdf @alice");
  });
});
