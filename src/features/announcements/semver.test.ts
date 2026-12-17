import { describe, expect, it } from "vitest";
import { compareSemver, isNewerVersion, maxVersion } from "./semver";

describe("compareSemver", () => {
  it("按 major.minor.patch 数值比较", () => {
    expect(compareSemver("0.3.2", "0.3.3")).toBeLessThan(0);
    expect(compareSemver("0.4.0", "0.3.9")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0", "1.0.0")).toBe(0);
  });

  it("缺省段补 0（`1.2` == `1.2.0`）", () => {
    expect(compareSemver("1.2", "1.2.0")).toBe(0);
    expect(compareSemver("1", "1.0.1")).toBeLessThan(0);
  });

  it("正式版大于同号预发布版（`0.3.3` > `0.3.3-beta`）", () => {
    expect(compareSemver("0.3.3", "0.3.3-beta")).toBeGreaterThan(0);
    expect(compareSemver("0.3.3-beta", "0.3.3")).toBeLessThan(0);
  });

  it("预发布按数值核心优先（`0.3.2-beta` < `0.3.3-beta`）", () => {
    expect(compareSemver("0.3.2-beta", "0.3.3-beta")).toBeLessThan(0);
  });

  it("预发布段更少者更小（`beta` < `beta.1`）", () => {
    expect(compareSemver("1.0.0-beta", "1.0.0-beta.1")).toBeLessThan(0);
    expect(compareSemver("1.0.0-beta.2", "1.0.0-beta.11")).toBeLessThan(0);
  });

  it("忽略前缀 v 与 build metadata", () => {
    expect(compareSemver("v1.2.3", "1.2.3")).toBe(0);
    expect(compareSemver("1.2.3+build1", "1.2.3+build9")).toBe(0);
  });

  it("无法解析的段按 0 处理，不抛错", () => {
    expect(() => compareSemver("garbage", "")).not.toThrow();
    expect(compareSemver("garbage", "0.0.0")).toBe(0);
  });
});

describe("isNewerVersion", () => {
  it("仅当严格更高时为真", () => {
    expect(isNewerVersion("0.3.3-beta", "0.3.2-beta")).toBe(true);
    expect(isNewerVersion("0.3.2-beta", "0.3.2-beta")).toBe(false);
    expect(isNewerVersion("0.3.1", "0.3.2")).toBe(false);
  });
});

describe("maxVersion", () => {
  it("返回较高版本，相等时返回第一个", () => {
    expect(maxVersion("0.3.2-beta", "0.3.3-beta")).toBe("0.3.3-beta");
    expect(maxVersion("1.0.0", "1.0.0")).toBe("1.0.0");
  });
});
