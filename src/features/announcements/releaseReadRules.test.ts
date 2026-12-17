/**
 * 版本说明已读规则（设计稿 11-03 第五节）：点开那一条才算已读，水位只升不降；全部已读推到最新。
 */
import { describe, expect, it } from "vitest";
import {
  isReleaseUnread,
  releaseReadAllWatermark,
  releaseReadWatermark,
  releaseUnreadCount,
} from "./releaseReadRules";

const ENTRIES = [{ version: "0.4.5" }, { version: "0.4.4" }, { version: "0.4.3-beta" }];

describe("releaseReadRules", () => {
  it("opening a newer note raises the watermark to that version", () => {
    expect(releaseReadWatermark("0.4.3-beta", "0.4.4")).toBe("0.4.4");
  });

  it("opening an older note never lowers the watermark", () => {
    expect(releaseReadWatermark("0.4.5", "0.4.3-beta")).toBe("0.4.5");
  });

  it("uses the opened version when there is no watermark yet", () => {
    expect(releaseReadWatermark(null, "0.4.4")).toBe("0.4.4");
  });

  it("only counts versions strictly above the watermark, none while unknown", () => {
    expect(releaseUnreadCount(ENTRIES, "0.4.3-beta")).toBe(2);
    expect(isReleaseUnread("0.4.4", "0.4.4")).toBe(false);
    expect(isReleaseUnread("0.4.5", null)).toBe(false);
    expect(releaseUnreadCount(ENTRIES, null)).toBe(0);
  });

  it("opening the middle note leaves only newer ones unread", () => {
    const next = releaseReadWatermark("0.4.3-beta", "0.4.4");
    expect(releaseUnreadCount(ENTRIES, next)).toBe(1);
  });

  it("read-all pushes the watermark to the newest entry and keeps it when empty", () => {
    expect(releaseReadAllWatermark("0.4.3-beta", ENTRIES)).toBe("0.4.5");
    expect(releaseReadAllWatermark("0.5.0", ENTRIES)).toBe("0.5.0");
    expect(releaseReadAllWatermark("0.4.4", [])).toBe("0.4.4");
    expect(releaseReadAllWatermark(null, [])).toBeNull();
  });
});
