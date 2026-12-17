import { beforeAll, describe, expect, it } from "vitest";
import { initI18n } from "../../../i18n";
import { movableSources } from "./useFileTreeActions";
import { moveConfirmMessage } from "./constants";

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("movableSources 拖拽移动校验（符合常理）", () => {
  it("剔除已在目标目录下的源", () => {
    expect(movableSources(["/root/a.txt"], "/root")).toEqual([]);
    expect(movableSources(["/root/sub/a.txt"], "/root/sub")).toEqual([]);
  });

  it("允许移动到不同目录", () => {
    expect(movableSources(["/root/a.txt"], "/root/sub")).toEqual(["/root/a.txt"]);
  });

  it("剔除目标即自身", () => {
    expect(movableSources(["/root/sub"], "/root/sub")).toEqual([]);
  });

  it("禁止把文件夹移动进它自己的子孙目录", () => {
    expect(movableSources(["/root/sub"], "/root/sub/child")).toEqual([]);
    expect(movableSources(["/root/sub"], "/root/sub/a/b/c")).toEqual([]);
  });

  it("仅前缀相同但不是子目录的兄弟目录仍允许", () => {
    // /root/sub 不是 /root/sub2 的祖先（缺少分隔符边界），应允许。
    expect(movableSources(["/root/sub"], "/root/sub2")).toEqual(["/root/sub"]);
  });

  it("批量：保留合法项、剔除非法项", () => {
    const sources = ["/root/a.txt", "/root/b.txt", "/root/dst", "/root/dst/keep.txt"];
    // 目标 /root/dst：a/b 合法；dst 自身非法；dst/keep.txt 已在其中非法。
    expect(movableSources(sources, "/root/dst")).toEqual(["/root/a.txt", "/root/b.txt"]);
  });

  it("兼容 Windows 反斜杠路径", () => {
    expect(movableSources(["C\\root\\a.txt"], "C\\root")).toEqual([]);
    expect(movableSources(["C\\root\\sub"], "C\\root\\sub\\child")).toEqual([]);
    expect(movableSources(["C\\root\\a.txt"], "C\\root\\sub")).toEqual(["C\\root\\a.txt"]);
  });

  it("忽略尾部分隔符差异", () => {
    expect(movableSources(["/root/a.txt"], "/root/")).toEqual([]);
    expect(movableSources(["/root/sub/"], "/root/sub")).toEqual([]);
  });

  it("剔除空路径", () => {
    expect(movableSources(["", "/root/a.txt"], "/root/sub")).toEqual(["/root/a.txt"]);
  });
});

describe("moveConfirmMessage 文案", () => {
  it("单项直接用名称", () => {
    expect(moveConfirmMessage("a.txt", 1, "sub")).toBe("将 “a.txt” 移动到 “sub” ？");
  });

  it("多项用首名 + 等 N 项概述", () => {
    expect(moveConfirmMessage("a.txt", 3, "根目录")).toBe("将 “a.txt” 等 3 项 移动到 “根目录” ？");
  });
});
