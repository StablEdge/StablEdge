/**
 * 手写完整性门禁（i18n-complete.mjs）规则 A / B / C / D 的单测；白名单校验与回归 fixture 见
 * i18n-complete-allow.test.mjs。fixture 全部用内存对象构造，不读真实语言包；hasSimplified 用桩函数注入。
 */
import { describe, expect, it } from "vitest";
import {
  KEYS_OK,
  RULE,
  checkComplete,
  keyParityReport,
  norm,
  residueFindings,
  skeleton,
} from "./i18n-complete.mjs";
import { ALLOWABLE_RULES } from "./i18n-complete-allow.mjs";
import { KEEP_ORIGINAL_BASIS, KEEP_ORIGINAL_REASON } from "./i18n-keep-original-constants.mjs";
import { I18N_ALL_LOCALES, I18N_PARITY_LOCALES } from "./i18n-locale-manifest.mjs";
import {
  NO_ALLOW,
  baseFiles,
  entry,
  keepEntry,
  rulesOf,
  run,
  sameEverywhere,
  withValues,
} from "./i18n-complete.fixture.mjs";

/** 给若干语种各登记一条 common:<key> 的保留原文（basis zh-CN）。 */
const keepFor = (locales, key, value, reasonCategory) =>
  locales.map((locale) =>
    keepEntry({
      locale,
      key,
      value,
      basis: KEEP_ORIGINAL_BASIS.ZH_CN,
      reason_category: reasonCategory,
    }),
  );

describe("成功路径", () => {
  it("全量一致、全部手写：零问题", () => {
    expect(run(baseFiles())).toEqual([]);
  });

  it("纯占位符 / 符号 / 数字值自动放行", () => {
    const files = baseFiles();
    const values = ["{{index}} / {{total}}", "+{{n}}", "{{percent}}%", "—", "<0>{{n}}</0>", "100%"];
    values.forEach((v, i) => withValues("common", `pure${i}`, sameEverywhere(v), files));
    expect(run(files)).toEqual([]);
  });

  it("品牌名「GitHub · {{n}}」：白名单 token 不再放行，逐语种登记保留原文后放行", () => {
    const files = withValues("common", "brand", sameEverywhere("GitHub · {{n}}"));
    // zh-TW / zh-HK 的值不含简体字，本来就不报。
    const reported = I18N_PARITY_LOCALES.filter((l) => !l.startsWith("zh-"));
    const allow = {
      tokens: [{ token: "GitHub", reason: "品牌名，所有语种保留拉丁字母" }],
      entries: [],
    };
    expect(rulesOf(run(files, { allow }))).toEqual([
      ...reported.map((l) => `same-as-zh-CN@${l}`),
      "allow-invalid@allow",
    ]);
    const keepOriginal = keepFor(reported, "brand", "GitHub · {{n}}", KEEP_ORIGINAL_REASON.BRAND);
    expect(run(files, { keepOriginal })).toEqual([]);
  });

  it("zh-TW / zh-HK 与 zh-CN 相同但不含简体字：放行", () => {
    const files = withValues("common", "cancel", {
      "zh-CN": "取消",
      "zh-TW": "取消",
      "zh-HK": "取消",
    });
    expect(run(files)).toEqual([]);
  });

  it("ja 的「保存」登记保留原文后放行", () => {
    const files = withValues("common", "save", { "zh-CN": "保存", "ja-JP": "保存" });
    const keepOriginal = keepFor(["ja-JP"], "save", "保存", KEEP_ORIGINAL_REASON.PROPER_NOUN);
    expect(rulesOf(run(files))).toEqual(["same-as-zh-CN@ja-JP"]);
    expect(run(files, { keepOriginal })).toEqual([]);
  });
});

describe("A 缺失（不可豁免）", () => {
  it("缺 key、多 key、缺文件、多文件", () => {
    const files = baseFiles();
    delete files["fr-FR"].common.nested;
    files["de-DE"].common.extra = "x";
    files["es-ES"] = { other: { a: "b" } };
    expect(rulesOf(run(files))).toEqual([
      "missing-file@es-ES",
      "extra-file@es-ES",
      "missing-key@fr-FR",
      "extra-key@de-DE",
    ]);
  });

  it("缺目录、多目录；白名单登记 missing-key 无效且本身报错", () => {
    const files = baseFiles();
    files["th-TH"] = null;
    const allow = { tokens: [], entries: [entry({ rule: "missing-key" })] };
    const issues = run(files, { allow, localeDirs: [...I18N_ALL_LOCALES, "xx-XX"] });
    expect(rulesOf(issues)).toEqual([
      "missing-locale-dir@th-TH",
      "extra-locale-dir@xx-XX",
      "allow-invalid@allow",
    ]);
    expect(issues[2].hint).toMatch(/A \/ D 规则不可豁免/);
  });

  it("keyParityReport 按 check-i18n-keys 的顺序给出 OK 记录与计数（嵌套 key 展平）", () => {
    const report = keyParityReport({ files: baseFiles() });
    expect(report).toHaveLength(I18N_PARITY_LOCALES.length);
    expect(report[0]).toMatchObject({ rule: KEYS_OK, locale: "en-US", ns: "common", count: 2 });
  });
});

describe("D 空值（不可豁免）", () => {
  it("空串、纯空白、非字符串都报，zh-CN 自身也查", () => {
    const files = withValues("common", "save", { "ko-KR": "", "ms-MY": "  \t", "zh-CN": "   " });
    files["ar-EG"].common.save = 3;
    files["bn-BD"].common.save = ["a"];
    const issues = run(files).filter((i) => i.rule === RULE.EMPTY || i.rule === RULE.NON_STRING);
    expect(rulesOf(issues)).toEqual([
      "empty@zh-CN",
      "non-string@ar-EG",
      "empty@ko-KR",
      "non-string@bn-BD",
      "empty@ms-MY",
    ]);
  });

  it("登记白名单也不能豁免空值", () => {
    const files = withValues("common", "save", { "fr-FR": "" });
    const allow = { tokens: [], entries: [entry({ rule: RULE.EMPTY, locales: ["fr-FR"] })] };
    expect(rulesOf(run(files, { allow }))).toEqual(["empty@fr-FR", "allow-invalid@allow"]);
  });
});

describe("B 未翻译", () => {
  it("fr 值等于 en-US：same-as-en-US", () => {
    const files = withValues("common", "save", {
      "en-US": "Save the file",
      "fr-FR": "Save the file",
    });
    expect(rulesOf(run(files))).toEqual(["same-as-en-US@fr-FR"]);
  });

  it("ja 值等于 zh-CN；en-US 值等于 zh-CN 只报 same-as-zh-CN", () => {
    const files = withValues("common", "save", { "zh-CN": "知识库", "ja-JP": "知识库" });
    withValues("common", "mode", { "zh-CN": "Agent Mode", "en-US": "Agent Mode" }, files);
    expect(rulesOf(run(files))).toEqual(["same-as-zh-CN@en-US", "same-as-zh-CN@ja-JP"]);
  });

  it("zh-TW 值等于 zh-CN 且含简体字「设」：报，提示按地区用语手写", () => {
    const files = withValues("common", "save", {
      "zh-CN": "设置",
      "zh-TW": "设置",
      "zh-HK": "設定",
    });
    const issues = run(files);
    expect(rulesOf(issues)).toEqual(["same-as-zh-CN@zh-TW"]);
    expect(issues[0].hint).toMatch(/含简体字/);
  });

  it("没有注入 hasSimplified 时直接抛错", () => {
    expect(() => checkComplete({ files: baseFiles(), allow: NO_ALLOW })).toThrow(/hasSimplified/);
  });

  it('zh-CN 与 en-US 相同的 key：白名单 locales ["*"] 不再放行，逐语种登记后放行', () => {
    const files = withValues("common", "secret", sameEverywhere("Client Secret"));
    const wildcard = entry({
      rule: "same-as-zh-CN",
      locales: ["*"],
      key: "common:secret",
      value: "Client Secret",
      reason: "钉钉平台字段名，所有语种原样保留",
    });
    // zh-TW / zh-HK 的值不含简体字，本来就不报。
    const reported = I18N_PARITY_LOCALES.filter((l) => !l.startsWith("zh-"));
    expect(run(files).map((i) => i.locale)).toEqual(reported);
    const viaAllow = run(files, { allow: { tokens: [], entries: [wildcard] } });
    expect(viaAllow.map((i) => i.locale)).toEqual([...reported, "allow"]);
    expect(viaAllow.at(-1).hint).toMatch(/i18n-keep-original\.json/);
    // en-US 只能以 zh-CN 为 basis；其余语种 zh-CN / en-US 任一作 basis 都行。
    const keepOriginal = reported.map((locale) =>
      keepEntry({
        locale,
        key: "secret",
        value: "Client Secret",
        basis: locale === "en-US" ? KEEP_ORIGINAL_BASIS.ZH_CN : KEEP_ORIGINAL_BASIS.EN_US,
        reason_category: KEEP_ORIGINAL_REASON.PROTOCOL_FORMAT,
      }),
    );
    expect(run(files, { keepOriginal })).toEqual([]);
  });
});

describe("边界", () => {
  it("NFC / NFD 写法与首尾、连续空白按同一值比较", () => {
    expect(norm("  Cafe\u0301   menu ")).toBe("Café menu");
    const files = withValues("common", "save", {
      "en-US": "Café menu",
      "fr-FR": " Cafe\u0301  menu",
    });
    expect(rulesOf(run(files))).toEqual(["same-as-en-US@fr-FR"]);
  });

  it("{{count}} 与文字混排不算纯占位符", () => {
    expect(skeleton("{{count}} files")).toBe("files");
    const files = withValues("common", "save", {
      "en-US": "{{count}} files",
      "de-DE": "{{count}} files",
    });
    expect(rulesOf(run(files))).toEqual(["same-as-en-US@de-DE"]);
  });

  it("token 按词边界、区分大小写匹配：GitHubx、github 不会被剥离", () => {
    expect(skeleton("GitHubx", ["GitHub"])).toBe("GitHubx");
    expect(skeleton("github", ["GitHub"])).toBe("github");
    expect(skeleton("GitHub: {{repo}}", ["GitHub"])).toBe("");
  });
});

describe("C 残留（标点、假名、扩展区；基本区汉字归 check-i18n-cjk）", () => {
  it("ko 出现「」报错并提示用 ‘…’", () => {
    const files = withValues("common", "save", { "ko-KR": "「표」로 전환" });
    const issues = run(files);
    expect(rulesOf(issues)).toEqual(["cjk-residue@ko-KR"]);
    expect(issues[0].hint).toMatch(/ko-KR 用 ‘…’/);
  });

  it("ms 出现「，」、es 出现假名、扩展 B 区汉字都报；ja、zh-TW 不查", () => {
    expect(residueFindings("ms-MY", "Simpan，tutup")).toEqual([
      { kind: "全角中文标点", chars: "，" },
    ]);
    expect(residueFindings("es-ES", "Abrir カタログ")).toEqual([
      { kind: "假名", chars: "カタログ" },
    ]);
    expect(residueFindings("de-DE", "Datei 𠀋")).toEqual([{ kind: "扩展区汉字", chars: "𠀋" }]);
    expect(residueFindings("ja-JP", "「保存」しました")).toEqual([]);
    expect(residueFindings("zh-TW", "「設定」")).toEqual([]);
  });

  it("基本区汉字不在这里重复报（交给 check-i18n-cjk），登记的例外照样记为已使用", () => {
    const files = withValues("common", "save", { "de-DE": "Status 状態" });
    expect(run(files)).toEqual([]);
    const allow = {
      tokens: [],
      entries: [
        entry({ rule: ALLOWABLE_RULES.CJK_RESIDUE, key: "common:save", value: "Status 状態" }),
      ],
    };
    expect(run(files, { allow })).toEqual([]);
  });
});
