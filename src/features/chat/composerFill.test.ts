// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { AttachedFile } from "../../components/Chat/chatInput";
import {
  createSkillChip,
  extractSkillNamesFromEditable,
  serializeEditable,
} from "../../components/Chat/chatInput";
import { applyComposerFill, mergeAttachedFiles, mergeQuotedText } from "./composerFill";

const FILE_MARKER = "<file:file-1|report.png|D:/work/report.png>";

function sinks() {
  let files: AttachedFile[] = [];
  let quote = "";
  const state = {
    get files() {
      return files;
    },
    get quote() {
      return quote;
    },
    setAttachedFiles: vi.fn((update: (prev: AttachedFile[]) => AttachedFile[]) => {
      files = update(files);
    }),
    setQuotedText: vi.fn((update: (prev: string) => string) => {
      quote = update(quote);
    }),
    syncFromDom: vi.fn(() => ""),
  };
  return state;
}

describe("applyComposerFill", () => {
  it("技能标签往返：发送时记下的技能名还原成 chip，再序列化回原文", () => {
    const composer = document.createElement("div");
    composer.append(createSkillChip("pdf"), document.createTextNode(" 读一下 "));
    const sent = serializeEditable(composer);
    const skills = extractSkillNamesFromEditable(composer);

    const el = document.createElement("div");
    applyComposerFill(el, sent, sinks(), { skills });

    const chip = el.querySelector("[data-skill-name]");
    expect(chip?.getAttribute("data-skill-name")).toBe("pdf");
    expect(serializeEditable(el)).toBe(sent);
    expect(extractSkillNamesFromEditable(el)).toEqual(["pdf"]);
  });

  it("没有记下技能名时 #pdf 保持纯文本，不召唤技能", () => {
    const el = document.createElement("div");
    applyComposerFill(el, "#pdf 读一下", sinks());

    expect(el.querySelector("[data-skill-name]")).toBeNull();
    expect(el.textContent).toBe("#pdf 读一下");
  });

  it("把文件 marker 还原成 chip，附件交给输入框状态，并同步 rawText", () => {
    const el = document.createElement("div");
    const target = sinks();

    applyComposerFill(el, `看看 ${FILE_MARKER} 这张图`, target);

    expect(el.querySelector("[data-file-id]")).not.toBeNull();
    expect(serializeEditable(el)).toBe(`看看 ${FILE_MARKER} 这张图`);
    expect(target.files.map((file) => file.id)).toEqual(["file-1"]);
    expect(target.syncFromDom).toHaveBeenCalledTimes(1);
  });

  it("旧消息原文里的 NUL 在进入输入框和引用状态前剥掉", () => {
    const el = document.createElement("div");
    const target = sinks();

    applyComposerFill(el, "{quote}引\u0000用{/quote}\n问\u0000题", target);

    expect(el.textContent).not.toContain("\u0000");
    expect(serializeEditable(el)).toBe("问题");
    expect(target.quote).toBe("引用");
  });

  it("只含 NUL 的原文视同空串，不动已有草稿", () => {
    const el = document.createElement("div");
    el.textContent = "已有草稿";
    const target = sinks();

    applyComposerFill(el, "\u0000\u0000", target);

    expect(el.textContent).toBe("已有草稿");
    expect(target.syncFromDom).not.toHaveBeenCalled();
  });

  it("输入框已有草稿时接在草稿后面（换行分隔），不覆盖", () => {
    const el = document.createElement("div");
    el.textContent = "已有草稿";

    applyComposerFill(el, "撤回的问题", sinks());

    expect(serializeEditable(el)).toBe("已有草稿\n撤回的问题");
  });

  it("开头的引用块交还给引用状态，不以 marker 原文出现在输入框", () => {
    const el = document.createElement("div");
    const target = sinks();

    applyComposerFill(el, "{quote}被引用的话{/quote}\n正文", target);

    expect(serializeEditable(el)).toBe("正文");
    expect(target.quote).toBe("被引用的话");
  });

  it("空串不改动输入框与草稿", () => {
    const el = document.createElement("div");
    el.textContent = "草稿";
    const target = sinks();

    applyComposerFill(el, "", target);

    expect(el.textContent).toBe("草稿");
    expect(target.syncFromDom).not.toHaveBeenCalled();
  });
});

describe("合并辅助", () => {
  it("已有引用时两段都保留", () => {
    expect(mergeQuotedText("", "新")).toBe("新");
    expect(mergeQuotedText("旧", "新")).toBe("旧\n\n新");
  });

  it("同一附件不重复追加", () => {
    const file: AttachedFile = { id: "a", name: "a.png", size: 0, path: "D:/a.png" };
    expect(mergeAttachedFiles([file], [file])).toEqual([file]);
  });
});
