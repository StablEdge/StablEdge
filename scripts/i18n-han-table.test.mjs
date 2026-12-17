/**
 * 简体字静态表（scripts/i18n-han-simplified.json）的完整性单测：防止表被悄悄改动或手改出错。
 * sha256 的算法与导出来源见表内 $comment。
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hasSimplified, isSimplifiedOnly, loadHanTable } from "./i18n-cjk.mjs";

const table = loadHanTable();
const keys = Object.keys(table.chars);
const HAN_RE = /^[\u3400-\u4dbf\u4e00-\u9fff]$/u;

describe("简体字静态表", () => {
  it("顶层字段齐全，count、sha256 与 chars 一致", () => {
    expect(typeof table.$comment).toBe("string");
    expect(table.$comment).toMatch(/@1\.3\.2 cn→t/);
    expect(table.$comment).toMatch(/Apache-2\.0/);
    expect(table.$comment).toMatch(/STCharacters/);
    expect(table.$comment).toMatch(/WHATWG/);
    expect(typeof table.source).toBe("string");
    expect(table.count).toBe(keys.length);
    const digest = createHash("sha256").update(JSON.stringify(table.chars), "utf8").digest("hex");
    expect(table.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).toBe(table.sha256);
  });

  it("代表字的 jis 标记", () => {
    for (const ch of "这们说对时过为发") {
      expect(table.chars[ch]?.jis, ch).toBe(false);
      expect(isSimplifiedOnly(ch), ch).toBe(true);
    }
    for (const ch of "国学声数写点当状号来会") {
      expect(table.chars[ch]?.jis, ch).toBe(true);
      expect(isSimplifiedOnly(ch), ch).toBe(false);
    }
  });

  it("日文新字体「対」「発」不在表中", () => {
    for (const ch of "対発") {
      expect(Object.hasOwn(table.chars, ch), ch).toBe(false);
      expect(isSimplifiedOnly(ch), ch).toBe(false);
    }
  });

  it("每个 t 都不等于键本身，且是非空字符串；jis 是布尔值", () => {
    for (const [ch, entry] of Object.entries(table.chars)) {
      expect(typeof entry.t === "string" && entry.t.length > 0, ch).toBe(true);
      expect(entry.t, ch).not.toBe(ch);
      expect(typeof entry.jis, ch).toBe("boolean");
      expect(Object.keys(entry).sort(), ch).toEqual(["jis", "t"]);
    }
  });

  it("所有键都是单码位汉字（U+3400–U+9FFF），按码位升序，没有重复", () => {
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys).size).toBe(keys.length);
    const bad = keys.filter((k) => Array.from(k).length !== 1 || !HAN_RE.test(k));
    expect(bad).toEqual([]);
    const cps = keys.map((k) => k.codePointAt(0));
    expect(cps.every((cp, i) => i === 0 || cp > cps[i - 1])).toBe(true);
  });

  it("hasSimplified 认表中任何字（含 jis=true 的同形字），不认繁体和假名", () => {
    expect(hasSimplified("设定")).toBe(true);
    expect(hasSimplified("国内")).toBe(true);
    expect(hasSimplified("設定を開く")).toBe(false);
    expect(hasSimplified("繁體中文")).toBe(false);
    expect(hasSimplified("")).toBe(false);
  });
});
