// @vitest-environment jsdom
/**
 * `/` 触发后插入技能 chip：只替换触发词本身，正文里路径中的 `/` 原样保留；
 * chip 显示 `/name`，序列化仍是内部协议 `#name`（旧草稿 / 队列 / 历史同一格式）。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/listen")>()),
  listenUiEvent: () => Promise.resolve(() => undefined),
  listenHostEvent: () => Promise.resolve(() => undefined),
}));
vi.mock("../../api/client", () => ({
  apiClient: { get: vi.fn().mockResolvedValue({ data: [] }) },
}));
vi.mock("./chatHelpers", () => ({ fetchSkillList: () => Promise.resolve([]) }));

import { extractSkillNamesFromEditable, hydrateEditable, serializeEditable } from "./chatInput";
import { useChatAutocomplete } from "./useChatAutocomplete";

const SKILL = "pptx";

function placeCaret(node: Node, offset: number) {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

describe("useChatAutocomplete.insertSkill", () => {
  let host: HTMLDivElement;
  beforeEach(() => {
    host = document.createElement("div");
    host.contentEditable = "true";
    document.body.append(host);
  });
  afterEach(() => host.remove());

  function typeAndInsert(before: string, after = "") {
    const node = document.createTextNode(before + after);
    host.append(node);
    placeCaret(node, before.length);
    const { result } = renderHook(() =>
      useChatAutocomplete({ editableRef: { current: host }, syncFromDom: () => "" }),
    );
    act(() => result.current.checkTriggers());
    expect(result.current.showSkillMenu).toBe(true);
    act(() => result.current.insertSkill(SKILL));
    expect(result.current.showSkillMenu).toBe(false);
  }

  it("行首输入 / 插入 chip：显示 /name，序列化为 #name", () => {
    typeAndInsert("/pp");
    const chip = host.querySelector("[data-skill-name]");
    expect(chip?.textContent).toBe(`/${SKILL}`);
    // chip 后补一个空格供继续输入。
    expect(serializeEditable(host)).toBe(`#${SKILL} `);
    expect(extractSkillNamesFromEditable(host)).toEqual([SKILL]);
  });

  it("只替换触发词，前面路径里的 / 原样保留", () => {
    typeAndInsert("把 src/x.ts 用 /pp", " 做成幻灯片");
    expect(serializeEditable(host)).toBe(`把 src/x.ts 用 #${SKILL}  做成幻灯片`);
  });

  it("路径里的 / 不唤起菜单", () => {
    const node = document.createTextNode("D:/a/b");
    host.append(node);
    placeCaret(node, node.length);
    const { result } = renderHook(() =>
      useChatAutocomplete({ editableRef: { current: host }, syncFromDom: () => "" }),
    );
    act(() => result.current.checkTriggers());
    expect(result.current.showSkillMenu).toBe(false);
  });

  it("旧数据兼容：草稿 / 队列里的 #name 按 hints 还原成 chip，再序列化不变", () => {
    const stored = `#${SKILL} 帮我做 PPT，#标题 不是技能`;
    hydrateEditable(host, stored, { skills: [SKILL] });
    const chips = host.querySelectorAll("[data-skill-name]");
    expect(chips).toHaveLength(1);
    expect(chips[0].textContent).toBe(`/${SKILL}`);
    expect(serializeEditable(host)).toBe(stored);
  });
});
