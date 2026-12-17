import { describe, expect, it } from "vitest";
import {
  CHAT_KEEP_ALIVE_MAX,
  composerHasPendingAttachments,
  markThreadComposerPending,
  saveThreadViewport,
  selectMountedThreads,
  takeThreadViewport,
  threadComposerPending,
  touchRecent,
} from "./threadKeepAlive";

describe("touchRecent", () => {
  it("把激活的标签提到最前并去掉已关闭的标签", () => {
    expect(touchRecent(["a", "b", "c"], "c", ["a", "b", "c"])).toEqual(["c", "a", "b"]);
    expect(touchRecent(["c", "a", "b"], "a", ["a", "c"])).toEqual(["a", "c"]);
    expect(touchRecent(["a"], null, ["a"])).toEqual(["a"]);
  });
});

describe("selectMountedThreads", () => {
  const tabs = ["a", "b", "c", "d", "e", "f"];
  const never = () => false;

  it("活动标签之外只保留最近激活的 max 个", () => {
    const mounted = selectMountedThreads(tabs, "f", ["f", "e", "d", "c", "b", "a"], never, 3);
    expect([...mounted].sort()).toEqual(["c", "d", "e", "f"]);
  });

  it("从未激活过的后台标签不挂载", () => {
    expect([...selectMountedThreads(tabs, "a", ["a"], never, 3)]).toEqual(["a"]);
  });

  it("不可卸载的标签超出上限也保留", () => {
    const mounted = selectMountedThreads(
      tabs,
      "f",
      ["f", "e", "d", "c", "b", "a"],
      (id) => id === "a",
      3,
    );
    expect([...mounted].sort()).toEqual(["a", "c", "d", "e", "f"]);
  });

  it("默认上限是每栏 2 个后台标签", () => {
    expect(CHAT_KEEP_ALIVE_MAX).toBe(2);
    const mounted = selectMountedThreads(tabs, "f", ["f", "e", "d", "c", "b", "a"], never);
    expect([...mounted].sort()).toEqual(["d", "e", "f"]);
  });

  it("已关闭的标签即使在最近列表里也不挂载", () => {
    expect([...selectMountedThreads(["a", "b"], "a", ["a", "z", "b"], never, 3)]).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("未落定附件登记与视口快照", () => {
  it("未落定附件登记按 thread 增删", () => {
    markThreadComposerPending("t", true);
    expect(threadComposerPending("t")).toBe(true);
    markThreadComposerPending("t", false);
    expect(threadComposerPending("t")).toBe(false);
  });

  it("只有复制中或有无路径占位附件时才算未落定；普通草稿与已存盘附件不算", () => {
    const stored = { path: "D:/a.png" };
    const placeholder = { path: "" };
    expect(composerHasPendingAttachments(false, [])).toBe(false);
    expect(composerHasPendingAttachments(false, [stored])).toBe(false);
    expect(composerHasPendingAttachments(true, [])).toBe(true);
    expect(composerHasPendingAttachments(false, [stored, placeholder])).toBe(true);
  });

  it("视口快照只能取一次", () => {
    saveThreadViewport("t", { following: false, anchorRoundId: "r", anchorOffset: 12 });
    expect(takeThreadViewport("t")).toEqual({
      following: false,
      anchorRoundId: "r",
      anchorOffset: 12,
    });
    expect(takeThreadViewport("t")).toBeUndefined();
  });
});
