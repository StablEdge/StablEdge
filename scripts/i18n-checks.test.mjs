/**
 * check-i18n-placeholders / check-i18n-forbidden 的核心函数单测。纯逻辑，不读真实 locale。
 */
import { describe, expect, it } from "vitest";
import { extractPlaceholders, keyInScope, placeholderDiff } from "./i18n-shared.mjs";
import {
  forbiddenHits,
  inForbiddenScope,
  loadForbidden,
  normalizeForMatch,
  scanLocale,
} from "./i18n-forbidden.mjs";
import { placeholderMismatches } from "./i18n-locale-io.mjs";

const forbidden = loadForbidden();
const hits = (locale, ns, key, value) => forbiddenHits({ forbidden, locale, ns, key, value });
const hit = (category, term) => [{ category, term }];
const SELF = "errors.revokedBySelf";

describe("placeholderMismatches", () => {
  const en = { a: { x: "Hi {{name}}, <0>go</0> %s", y: "Plain", z: "%d of %d" } };

  it("一致时为空", () => {
    const fr = { a: { x: "Salut {{name}}, <0>va</0> %s", y: "Simple", z: "%d sur %d" } };
    expect(placeholderMismatches("fr-FR", en, fr)).toEqual([]);
  });

  it("列出缺少与多出的占位符（按多重集）", () => {
    const zh = { a: { x: "你好 {{名字}} <0>去</0> %s", y: "纯文本 {{x}}", z: "%d / 共" } };
    expect(placeholderMismatches("zh-CN", en, zh)).toEqual([
      { locale: "zh-CN", id: "a:x", missing: ["{{name}}"], extra: ["{{名字}}"] },
      { locale: "zh-CN", id: "a:y", missing: [], extra: ["{{x}}"] },
      { locale: "zh-CN", id: "a:z", missing: ["%d"], extra: [] },
    ]);
  });

  it("缺 namespace 或缺 key 不报（由 check-i18n-keys 负责）", () => {
    expect(placeholderMismatches("de-DE", en, {})).toEqual([]);
    expect(placeholderMismatches("de-DE", en, { a: {} })).toEqual([]);
  });

  it("JSON 示例的花括号不算占位符，示例内容本地化不报", () => {
    const json = '{ "mcpServers": { "name": { "command": "npx", "args": ["-y", "pkg@1"] } } }';
    const zhJson =
      '{ "mcpServers": { "名称": { "command": "npx", "args": ["-y", "包名@版本"] } } }';
    expect(extractPlaceholders(json)).toEqual([]);
    expect(extractPlaceholders('{"a":1}')).toEqual([]);
    expect(extractPlaceholders("{ query }")).toEqual([]);
    expect(placeholderMismatches("zh-CN", { s: { k: json } }, { s: { k: zhJson } })).toEqual([]);
  });

  it("{name} / {user.name} / {{count}} / <0> / %s 照常计数", () => {
    expect(extractPlaceholders("{name} {user.name} {{count}} <0>x</0> <1/> %s %d %1$s")).toEqual(
      ["%1$s", "%d", "%s", "<0>", "</0>", "<1/>", "{name}", "{user.name}", "{{count}}"].sort(),
    );
    expect(placeholderDiff("Contain {query}", "包含 {查询}")).toEqual({
      missing: ["{query}"],
      extra: [],
    });
  });

  it("placeholderDiff 识别 <1/> 与 %1$s", () => {
    expect(placeholderDiff("A <1/> %1$s", "B %1$s")).toEqual({ missing: ["<1/>"], extra: [] });
  });
});

describe("keyInScope", () => {
  it("裸 key 模式与带命名空间模式、通配符", () => {
    expect(keyInScope("kb", "channel.title", ["channel.*"])).toBe(true);
    expect(keyInScope("kb", "channel.title", ["chat:channel.*"])).toBe(false);
    expect(keyInScope("tasks", "graph.open", ["tasks:*"])).toBe(true);
    expect(keyInScope("kb", "plugins.activation.onDemandHint", ["plugins.activation.*Hint"])).toBe(
      true,
    );
  });

  it("空模式表视为全量", () => {
    expect(keyInScope("a", "b", [])).toBe(true);
    expect(keyInScope("a", "b", undefined)).toBe(true);
  });
});

describe("禁用词范围（只看 scopeKeys）", () => {
  const gateScope = (ns, key) => inForbiddenScope({ forbidden, ns, key });

  it.each([
    ["colleagueShare", "entry.revoked", true],
    ["colleagueShare", "viewer.revokedBySelf", true],
    ["colleagueShare", "viewer.purged", true],
    ["colleagueShare", "viewer.revokeConfirm.body", true],
    // 冻结进 scopeKeys 的 E 类 key
    ["colleagueShare", "viewer.revoke", true],
    ["kb", "channel.remoteControl.title", true],
    ["tasks", "graph.title", true],
    ["colleagueShare", "viewer.close", false],
    ["shell", "nav.issues", true],
    ["settings", "nav.memoryPrompts", true],
    ["pages", "issues.title", true],
    ["pages", "issues.intake.source.colleague", true],
    ["pages", "issues.column.title", false],
  ])("%s:%s → %s", (ns, key, expected) => {
    expect(gateScope(ns, key)).toBe(expected);
  });

  it("不在 scopeKeys 里的 key 不扫；空 scopeKeys 一条都不扫", () => {
    expect(gateScope("tasks", "x")).toBe(false);
    expect(gateScope("settings", "issueIntake.hint")).toBe(false);
    expect(inForbiddenScope({ forbidden: { scopeKeys: [] }, ns: "shell", key: "nav.issues" })).toBe(
      false,
    );
  });
});

describe("禁用词命中", () => {
  it("整词匹配，不误伤包含它的长词", () => {
    expect(hits("es-ES", "shell", "nav.issues", "Problemas")).toEqual(hit("todo", "Problemas"));
    expect(hits("es-ES", "shell", "nav.issues", "Pendientes")).toEqual([]);
    expect(hits("fr-FR", "x", "y", "Rappels")).toEqual([]);
    expect(hits("fr-FR", "x", "y", "a rappelé ce transfert")).toEqual(hit("revoke", "rappelé"));
  });

  it("ru 词干 вспомн*，ё / е 等价", () => {
    expect(hits("ru-RU", "x", "y", "Отправитель вспомнил")).toEqual(hit("revoke", "вспомн*"));
    expect(hits("ru-RU", "x", "y", "двигаться вперед")).toEqual(hit("forward", "вперёд"));
    expect(normalizeForMatch("Вперёд")).toBe("вперед");
  });

  it("ar 去变音符后子串匹配；同一类只记一条", () => {
    expect(hits("ar-EG", "x", "y", "استذكر المرسل هذا")).toEqual(hit("revoke", "استذكر"));
    expect(hits("ar-EG", "x", "y", "تذكر")).toEqual(hit("revoke", "تذكّر"));
  });

  it("例外词剔除：ms ingatan、th หน่วยความจำ / จำนวน 不算「记得」", () => {
    expect(hits("ms-MY", "settings", "nav.memoryPrompts", "Ingatan & Gesaan")).toEqual([]);
    expect(hits("ms-MY", "x", "y", "Anda mengingati semula ini")).toEqual(hit("revoke", "*ingat*"));
    expect(hits("th-TH", "settings", "nav.memoryPrompts", "หน่วยความจำและพรอมต์")).toEqual([]);
    expect(hits("th-TH", "x", "y", "จำนวนรายการ")).toEqual([]);
    expect(hits("th-TH", "x", "y", "จำสิ่งนี้")).toEqual(hit("revoke", "จำ"));
  });

  it("de revokedBySelf 不能出现 Sie hat，其他 key 不限", () => {
    const de = (key, value) => hits("de-DE", "colleagueShare", key, value);
    expect(de(SELF, "Sie hat dies zurückgezogen")).toEqual(hit("pronoun", "Sie hat"));
    expect(de(SELF, "Sie haben dies zurückgezogen")).toEqual([]);
    expect(de("errors.revoked", "Sie hat dies zurückgezogen")).toEqual([]);
  });

  it("scanLocale 只报范围内的 key", () => {
    const enFiles = {
      shell: { "nav.issues": "Issues", "nav.help": "Problems?" },
      kb: { tip: "Problems" },
    };
    const localeFiles = {
      shell: { "nav.issues": "Problemas", "nav.help": "¿Ayuda?" },
      kb: { tip: "Problemas" },
    };
    const found = scanLocale({ forbidden, locale: "es-ES", enFiles, localeFiles });
    expect(found).toEqual([
      {
        locale: "es-ES",
        id: "shell:nav.issues",
        category: "todo",
        term: "Problemas",
        value: "Problemas",
      },
    ]);
  });
});
