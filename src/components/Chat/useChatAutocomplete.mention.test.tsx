// @vitest-environment jsdom
/**
 * `@` 同事候选：空 / 失败 / 截断状态、个人账号不弹菜单、插入的 chip 带 uuid，
 * 本地的 mentionUsers 仍只是用户名（不再下发 sidecar，转发走 share），旧草稿 chip（无 uuid）照常回填。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../platform/listen", () => ({
  listenUiEvent: () => Promise.resolve(() => undefined),
}));
const api = vi.hoisted(() => ({
  get: vi.fn().mockResolvedValue({ data: [] }),
  getEnterprise: vi.fn(),
}));
vi.mock("../../api/client", () => ({ apiClient: api }));
const auth = vi.hoisted(() => ({
  getEnterpriseToken: vi.fn<() => string | null>(() => "enterprise-token"),
}));
vi.mock("../../api/auth", () => ({ authManager: auth }));
vi.mock("./chatHelpers", () => ({ fetchSkillList: () => Promise.resolve([]) }));

import {
  extractMentionNamesFromEditable,
  extractMentionTargetsFromEditable,
  hydrateEditable,
  serializeEditable,
} from "./chatInput";
import { readComposerPayload } from "../../features/chat/composer/composerPayload";
import { useChatAutocomplete } from "./useChatAutocomplete";

const ALICE = {
  user_uuid: "u-alice",
  company_user_uuid: "cu-alice",
  username: "alice",
  real_name: "爱丽丝",
  department_name: "研发部",
};

function placeCaret(node: Node, offset: number) {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

describe("useChatAutocomplete @ 同事", () => {
  let host: HTMLDivElement;
  beforeEach(() => {
    host = document.createElement("div");
    host.contentEditable = "true";
    document.body.append(host);
    api.getEnterprise.mockReset();
    auth.getEnterpriseToken.mockReset();
    auth.getEnterpriseToken.mockReturnValue("enterprise-token");
  });
  afterEach(() => host.remove());

  function typeAt(text: string) {
    const node = document.createTextNode(text);
    host.append(node);
    placeCaret(node, node.length);
    const hook = renderHook(() =>
      useChatAutocomplete({ editableRef: { current: host }, syncFromDom: () => "" }),
    );
    act(() => hook.result.current.checkTriggers());
    return hook;
  }

  it("请求成功但列表为空：mentionNotice=empty", async () => {
    api.getEnterprise.mockResolvedValue({ items: [], truncated: false });
    const { result } = typeAt("@zz");
    await waitFor(() => expect(result.current.mentionNotice).toBe("empty"));
    expect(api.getEnterprise).toHaveBeenCalledWith("/colleagues?keyword=zz&limit=20");
    expect(result.current.filteredColleagues).toEqual([]);
  });

  it("请求异常：mentionNotice=loadFailed", async () => {
    api.getEnterprise.mockRejectedValue(new Error("HTTP 500"));
    const { result } = typeAt("@a");
    await waitFor(() => expect(result.current.mentionNotice).toBe("loadFailed"));
    expect(result.current.filteredColleagues).toEqual([]);
  });

  it("个人账号（无企业 token）：不请求、无错误态、没有候选（菜单不弹）", async () => {
    auth.getEnterpriseToken.mockReturnValue(null);
    const { result } = typeAt("@a");
    await new Promise((resolve) => setTimeout(resolve, 400));
    await act(async () => {});
    expect(api.getEnterprise).not.toHaveBeenCalled();
    expect(result.current.mentionNotice).toBeNull();
    expect(result.current.filteredColleagues).toEqual([]);
    expect(result.current.colleaguesTruncated).toBe(false);
  });

  it("UB 信封 {code:0, data:{items, truncated:true}}：解出候选并标记截断", async () => {
    api.getEnterprise.mockResolvedValue({
      code: 0,
      message: "ok",
      data: { items: [ALICE], truncated: true },
    });
    const { result } = typeAt("@al");
    await waitFor(() => expect(result.current.filteredColleagues).toHaveLength(1));
    expect(result.current.filteredColleagues[0].user_uuid).toBe("u-alice");
    expect(result.current.colleaguesTruncated).toBe(true);
    expect(result.current.mentionNotice).toBeNull();
  });

  it("UB 信封 code 非成功码：进入加载失败，而不是「没有匹配」", async () => {
    api.getEnterprise.mockResolvedValue({ code: 4031, message: "denied", data: null });
    const { result } = typeAt("@al");
    await waitFor(() => expect(result.current.mentionNotice).toBe("loadFailed"));
    expect(result.current.filteredColleagues).toEqual([]);
  });

  it("truncated=true 透传给菜单", async () => {
    api.getEnterprise.mockResolvedValue({ items: [ALICE], truncated: true });
    const { result } = typeAt("@al");
    await waitFor(() => expect(result.current.filteredColleagues).toHaveLength(1));
    expect(result.current.colleaguesTruncated).toBe(true);
    expect(result.current.mentionNotice).toBeNull();
  });

  it("插入的 chip 带 data-mention-uuid 与 data-mention-user；mention_users 仍是用户名", async () => {
    api.getEnterprise.mockResolvedValue({ items: [ALICE], truncated: false });
    const { result } = typeAt("问问 @al");
    await waitFor(() => expect(result.current.filteredColleagues).toHaveLength(1));
    act(() => result.current.insertMention(result.current.filteredColleagues[0]));

    const chip = host.querySelector("[data-mention-user]");
    expect(chip?.getAttribute("data-mention-user")).toBe("alice");
    expect(chip?.getAttribute("data-mention-uuid")).toBe("u-alice");
    expect(chip?.textContent).toBe("@爱丽丝");
    expect(serializeEditable(host)).toBe("问问 @alice ");
    expect(extractMentionNamesFromEditable(host)).toEqual(["alice"]);
    expect(readComposerPayload(host).mentionUsers).toEqual(["alice"]);
    expect(extractMentionTargetsFromEditable(host)).toEqual([
      { user_uuid: "u-alice", username: "alice", display_name: "爱丽丝" },
    ]);
  });

  it("旧草稿只有 data-mention-user：照常回填显示，extract 的 user_uuid 为空串", () => {
    const stored = "@bob 看一下";
    hydrateEditable(host, stored, { mentions: ["bob"] });
    const chip = host.querySelector("[data-mention-user]");
    expect(chip?.getAttribute("data-mention-user")).toBe("bob");
    expect(chip?.hasAttribute("data-mention-uuid")).toBe(false);
    expect(chip?.textContent).toBe("@bob");
    expect(serializeEditable(host)).toBe(stored);
    expect(readComposerPayload(host).mentionUsers).toEqual(["bob"]);
    expect(extractMentionTargetsFromEditable(host)).toEqual([
      { user_uuid: "", username: "bob", display_name: "bob" },
    ]);
  });
});
