// @vitest-environment jsdom
/**
 * 回归：`/` / `@` 触发判断只看光标所在文本节点尾部的固定窗口，不再从开头克隆整个输入框。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../platform/listen", () => ({
  listenUiEvent: () => Promise.resolve(() => undefined),
}));
const api = vi.hoisted(() => ({
  get: vi.fn().mockResolvedValue({ data: [] }),
  getEnterprise: vi.fn().mockResolvedValue({ items: [], truncated: false }),
}));
vi.mock("../../api/client", () => ({ apiClient: api }));
const auth = vi.hoisted(() => ({ getEnterpriseToken: vi.fn(() => "enterprise-token") }));
vi.mock("../../api/auth", () => ({ authManager: auth }));
vi.mock("./chatHelpers", () => ({ fetchSkillList: () => Promise.resolve([]) }));

import {
  TRIGGER_LOOKBEHIND_CHARS,
  textBeforeCaretTail,
  useChatAutocomplete,
} from "./useChatAutocomplete";

function placeCaret(node: Node, offset: number) {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

describe("useChatAutocomplete 尾部窗口", () => {
  let host: HTMLDivElement;
  beforeEach(() => {
    host = document.createElement("div");
    host.contentEditable = "true";
    document.body.append(host);
  });
  afterEach(() => host.remove());

  it("只取光标前固定长度的尾部", () => {
    const text = `${"x".repeat(TRIGGER_LOOKBEHIND_CHARS * 10)} /foo`;
    const node = document.createTextNode(text);
    host.append(node);
    placeCaret(node, text.length);
    const tail = textBeforeCaretTail(host);
    expect(tail).toHaveLength(TRIGGER_LOOKBEHIND_CHARS);
    expect(tail.endsWith(" /foo")).toBe(true);
  });

  it("超长输入框里 /foo 与 @bar 结尾仍能触发，且不克隆 DOM", () => {
    const cloneSpy = vi.spyOn(Range.prototype, "cloneContents");
    for (let i = 0; i < 500; i += 1) {
      const div = document.createElement("div");
      div.textContent = `line ${i}`;
      host.append(div);
    }
    const tail = document.createTextNode("看看 /foo");
    host.append(tail);
    placeCaret(tail, tail.length);
    const { result } = renderHook(() =>
      useChatAutocomplete({ editableRef: { current: host }, syncFromDom: () => "" }),
    );

    act(() => result.current.checkTriggers());
    expect(result.current.showSkillMenu).toBe(true);
    expect(result.current.showMentionMenu).toBe(false);

    tail.textContent = "找 @bar";
    placeCaret(tail, tail.length);
    act(() => result.current.checkTriggers());
    expect(result.current.showMentionMenu).toBe(true);
    expect(result.current.showSkillMenu).toBe(false);
    expect(cloneSpy).not.toHaveBeenCalled();
    cloneSpy.mockRestore();
  });

  it("输入 @ 后走 getEnterprise 拉同事，返回列表时菜单显示候选", async () => {
    api.get.mockClear();
    // 前一个用例的防抖定时器可能晚到，按关键词分流，避免串台。
    api.getEnterprise.mockImplementation((path: string) =>
      Promise.resolve({
        items: path.includes("keyword=al&")
          ? [
              {
                user_uuid: "u-1",
                company_user_uuid: "cu-1",
                username: "alice",
                real_name: "爱丽丝",
              },
            ]
          : [],
        truncated: false,
      }),
    );
    const node = document.createTextNode("问问 @al");
    host.append(node);
    placeCaret(node, node.length);
    const { result } = renderHook(() =>
      useChatAutocomplete({ editableRef: { current: host }, syncFromDom: () => "" }),
    );

    act(() => result.current.checkTriggers());
    await waitFor(() => expect(result.current.filteredColleagues).toHaveLength(1));
    expect(api.getEnterprise).toHaveBeenCalledWith("/colleagues?keyword=al&limit=20");
    expect(api.get).not.toHaveBeenCalledWith(expect.stringContaining("/colleagues"));
    expect(result.current.showMentionMenu).toBe(true);
    expect(result.current.filteredColleagues[0].username).toBe("alice");
    api.getEnterprise.mockReset();
    api.getEnterprise.mockResolvedValue({ items: [], truncated: false });
  });

  it("有企业身份但接口失败时不抛错，候选为空并标记加载失败", async () => {
    api.getEnterprise.mockClear();
    api.getEnterprise.mockRejectedValue(new Error("HTTP 401"));
    const node = document.createTextNode("@");
    host.append(node);
    placeCaret(node, node.length);
    const { result } = renderHook(() =>
      useChatAutocomplete({ editableRef: { current: host }, syncFromDom: () => "" }),
    );

    act(() => result.current.checkTriggers());
    await waitFor(() =>
      expect(api.getEnterprise).toHaveBeenCalledWith("/colleagues?keyword=&limit=20"),
    );
    await act(async () => {});
    expect(result.current.filteredColleagues).toEqual([]);
    expect(result.current.mentionNotice).toBe("loadFailed");
    expect(result.current.mentionMenuIdx).toBe(0);
    api.getEnterprise.mockReset();
    api.getEnterprise.mockResolvedValue({ items: [], truncated: false });
  });

  it("光标不在文本节点里时不触发", () => {
    host.append(document.createTextNode("/foo"));
    placeCaret(host, host.childNodes.length);
    expect(textBeforeCaretTail(host)).toBe("");
  });
});
