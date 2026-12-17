/**
 * 手写完整性门禁：白名单校验（i18n-complete-allow.mjs）与回归 fixture 的单测。
 * fixture 全部用内存对象构造（i18n-complete.fixture.mjs），只有「仓库例外表结构合格」一条读真实白名单。
 */
import { describe, expect, it } from "vitest";
import { RULE, summarizeIssues } from "./i18n-complete.mjs";
import {
  ALLOWABLE_RULES,
  allowSchemaIssues,
  cjkAllowView,
  loadCompleteAllow,
  reasonProblem,
} from "./i18n-complete-allow.mjs";
import { entry, rulesOf, run, withValues } from "./i18n-complete.fixture.mjs";

describe("白名单校验", () => {
  const schema = (entries, tokens = []) =>
    allowSchemaIssues({ tokens, entries })
      .map((i) => i.hint)
      .join("\n");

  it("缺 reason、reason 过短或是占位词", () => {
    expect(schema([entry({ reason: "" })])).toMatch(/缺少 reason/);
    expect(reasonProblem("短理由")).toMatch(/至少 6 个字符/);
    expect(reasonProblem("TODO：later")).toMatch(/占位词/);
    expect(reasonProblem("待定待定待定")).toMatch(/占位词/);
  });

  it("rule 非法、key 通配、语种不在清单、重复条目、未知字段", () => {
    const text = schema([
      entry({ rule: "empty" }),
      entry({ key: "common:*" }),
      entry({ locales: ["xx-XX"] }),
      entry({ extra: 1 }),
      entry(),
      entry(),
    ]);
    expect(text).toMatch(/rule 只能是/);
    expect(text).toMatch(/key 不允许通配/);
    expect(text).toMatch(/不在 I18N_PARITY_LOCALES/);
    expect(text).toMatch(/未知字段 extra/);
    expect(text).toMatch(/重复/);
  });

  it("same-as 条目与非空 tokens 一律不收，指向保留原文登记册", () => {
    const text = schema(
      [entry({ rule: "same-as-zh-CN" }), entry({ rule: "same-as-en-US", key: "common:x" })],
      [{ token: "GitHub", reason: "品牌名，所有语种保留拉丁字母" }],
    );
    expect(text.match(/保留原文逐条登记到 i18n-keep-original\.json/gu)).toHaveLength(3);
    expect(text).toMatch(/entries\[0\] rule same-as-zh-CN 不在这里登记/);
    expect(text).toMatch(/entries\[1\] rule same-as-en-US 不在这里登记/);
    expect(text).toMatch(/tokens\[0\] 已停用/);
    expect(ALLOWABLE_RULES).toEqual({ CJK_RESIDUE: "cjk-residue" });
  });

  it("失效条目：key 不存在、值已变、不再被命中；token 已停用、不生效", () => {
    const files = withValues("common", "term", { "de-DE": "Terminal（Shell）" });
    const allow = {
      tokens: [{ token: "Slack", reason: "品牌名，所有语种保留拉丁字母" }],
      entries: [
        entry(),
        entry({ key: "common:gone" }),
        entry({ locales: ["fr-FR"] }),
        entry({ locales: ["es-ES"], key: "common:save", value: "save-es-ES" }),
      ],
    };
    const issues = run(files, { allow });
    const hintsOf = (rule) => issues.filter((i) => i.rule === rule).map((i) => i.hint);
    expect(hintsOf(RULE.ALLOW_STALE)).toEqual([
      expect.stringMatching(/entries\[1\] key 在 zh-CN 中不存在/),
      expect.stringMatching(/entries\[2\] fr-FR 当前值与 value 不一致/),
      expect.stringMatching(/entries\[3\] es-ES 未被任何命中使用/),
    ]);
    expect(hintsOf(RULE.ALLOW_INVALID)).toEqual([expect.stringMatching(/tokens\[0\] 已停用/)]);
    expect(hintsOf(RULE.CJK_RESIDUE)).toEqual([]);
  });

  it('"*" 只能用于 zh-CN 与 en-US 值相同的 key', () => {
    const files = withValues("common", "term", {
      "zh-CN": "终端",
      "en-US": "Terminal",
      "de-DE": "Terminal（Shell）",
    });
    const allow = { tokens: [], entries: [entry({ locales: ["*"] })] };
    const issues = run(files, { allow });
    expect(rulesOf(issues)).toEqual(["allow-invalid@allow"]);
    expect(issues[0].hint).toMatch(/只能用于 zh-CN 与 en-US 值相同/);
  });

  it("仓库里的唯一例外表结构合格，check-i18n-cjk 的视图只取含汉字的 cjk-residue 条目", () => {
    const doc = loadCompleteAllow();
    expect(allowSchemaIssues(doc)).toEqual([]);
    expect(doc.tokens).toEqual([]);
    expect(cjkAllowView(doc, "de-DE").entries.map((e) => e.value)).toEqual([
      "简体中文",
      "繁體中文",
      "香港繁體",
      "日本語",
    ]);
    const scoped = {
      tokens: [],
      entries: [entry({ rule: ALLOWABLE_RULES.CJK_RESIDUE, locales: ["ko-KR"], value: "中" })],
    };
    expect(cjkAllowView(scoped, "ko-KR").entries).toHaveLength(1);
    expect(cjkAllowView(scoped, "th-TH").entries).toEqual([]);
  });
});

describe("回归 fixture（3fabfc8e8 上的真实样例）", () => {
  it("ko / th / ms 的「」都被拦下", () => {
    const files = withValues("chat", "chart.loadFailed", {
      "ko-KR": "차트 렌더러를 불러오지 못했습니다. 「표」로 전환하여 데이터를 확인할 수 있습니다.",
      "th-TH": "「{{name}}」มีการแก้ไขที่ยังไม่ได้บันทึก ต้องการบันทึกก่อนปิดหรือไม่",
      "ms-MY":
        "Pasti mahu memadam「{{name}}」? Selepas dipadam, ia tidak boleh dipulihkan dalam klien.",
    });
    expect(rulesOf(run(files).filter((i) => i.rule === RULE.CJK_RESIDUE))).toEqual([
      "cjk-residue@ko-KR",
      "cjk-residue@ms-MY",
      "cjk-residue@th-TH",
    ]);
  });

  it("de 拼接语序（Schließen Browser）门禁抓不到，只能人工审校；但照抄 en-US 会被拦", () => {
    const files = withValues("common", "toolName.browser.close", {
      "en-US": "Close browser",
      "de-DE": "Schließen Browser",
      "fr-FR": "Close browser",
    });
    expect(rulesOf(run(files))).toEqual(["same-as-en-US@fr-FR"]);
  });

  it("summarizeIssues 按规则、语种计数，零计数的规则也列出", () => {
    const files = withValues("common", "save", {
      "en-US": "Save it",
      "fr-FR": "Save it",
      "de-DE": "Save it",
    });
    const summary = summarizeIssues(run(files));
    expect(summary.find((s) => s.rule === RULE.SAME_AS_EN_US)).toEqual({
      rule: RULE.SAME_AS_EN_US,
      total: 2,
      byLocale: { "fr-FR": 1, "de-DE": 1 },
    });
    expect(summary.find((s) => s.rule === RULE.MISSING_KEY).total).toBe(0);
  });
});
