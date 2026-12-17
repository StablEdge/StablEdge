/**
 * 保留原文登记册（i18n-keep-original.mjs）的单测：①～④ 四条规则、结构校验、空登记册不改变行为。
 * 语言包全部用内存 fixture（i18n-complete.fixture.mjs），不写 src/i18n/locales；
 * 例外：「仓库登记册」一条只读仓库登记册与 src/i18n/locales，对照当前语言包；
 * 「读文件」用例把登记册写进系统临时目录再读回，用完即删。
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RULE, checkComplete, flattenLocale } from "./i18n-complete.mjs";
import {
  KEEP_ORIGINAL_BASIS,
  KEEP_ORIGINAL_FILE,
  KEEP_ORIGINAL_REASON,
  KEEP_ORIGINAL_REASON_LABEL,
} from "./i18n-keep-original-constants.mjs";
import {
  inspectKeepOriginal,
  keepEntryProblems,
  keepOriginalGate,
  loadKeepOriginal,
} from "./i18n-keep-original.mjs";
import { loadLocale } from "./i18n-locale-io.mjs";
import { I18N_ALL_LOCALES } from "./i18n-locale-manifest.mjs";
import {
  NO_ALLOW,
  baseFiles,
  hasSimplified,
  keepEntry,
  rulesOf,
  run,
  withValues,
} from "./i18n-complete.fixture.mjs";

/** de-DE 与 fr-FR 的 common:brand 都照抄 en-US 的「GitHub」：未登记时各报一条 same-as-en-US。 */
const brandFiles = (over = {}) =>
  withValues("common", "brand", {
    "en-US": "GitHub",
    "de-DE": "GitHub",
    "fr-FR": "GitHub",
    ...over,
  });

const only = (issues, rule) => issues.filter((i) => i.rule === rule);

describe("空登记册：门禁行为不变", () => {
  it("keepOriginal 为 []、省略不传，与改造前的 same-as 结果相同", () => {
    const files = brandFiles();
    const expected = ["same-as-en-US@fr-FR", "same-as-en-US@de-DE"];
    expect(rulesOf(run(files, { keepOriginal: [] }))).toEqual(expected);
    const omitted = checkComplete({ files, allow: NO_ALLOW, hasSimplified });
    expect(rulesOf(omitted)).toEqual(expected);
  });

  it("仓库登记册是合格的数组：对照当前语言包没有 invalid / stale / mismatch，类别都在枚举里", () => {
    const doc = loadKeepOriginal();
    expect(Array.isArray(doc)).toBe(true);
    const flat = Object.fromEntries(I18N_ALL_LOCALES.map((l) => [l, flattenLocale(loadLocale(l))]));
    expect(keepOriginalGate(doc, flat).issues).toEqual([]);
    const reasons = Object.values(KEEP_ORIGINAL_REASON);
    const unknown = doc.filter((e) => !reasons.includes(e.reason_category));
    expect(unknown).toEqual([]);
  });
});

describe("登记后逐条放行", () => {
  it("locale + ns + key + 完整 value 都对上才放行，只放行登记的那个语种", () => {
    const issues = run(brandFiles(), { keepOriginal: [keepEntry()] });
    expect(rulesOf(issues)).toEqual(["same-as-en-US@fr-FR"]);
  });

  it("basis 为 zh-CN：ja-JP 的「保存」放行", () => {
    const files = withValues("common", "save", { "zh-CN": "保存", "ja-JP": "保存" });
    const keepOriginal = [
      keepEntry({
        locale: "ja-JP",
        key: "save",
        value: "保存",
        basis: KEEP_ORIGINAL_BASIS.ZH_CN,
        reason_category: KEEP_ORIGINAL_REASON.PROPER_NOUN,
      }),
    ];
    expect(run(files, { keepOriginal })).toEqual([]);
  });
});

describe("① 当前译文必须完全等于登记的 value", () => {
  it("已被翻译：报 keep-original-mismatch，指明 locale / ns / key 与原因", () => {
    const issues = run(brandFiles({ "de-DE": "GitHub-Konto" }), { keepOriginal: [keepEntry()] });
    expect(rulesOf(issues)).toEqual(["same-as-en-US@fr-FR", "keep-original-mismatch@de-DE"]);
    expect(issues[1]).toMatchObject({ ns: "common", key: "brand", value: "GitHub-Konto" });
    expect(issues[1].hint).toMatch(/^i18n-keep-original\.json\[0\] 当前译文 "GitHub-Konto"/);
    expect(issues[1].hint).toMatch(/删除这条登记/);
  });

  it("只多了空白（按 norm 仍算 same-as）：照样不放行，同时报 mismatch", () => {
    const issues = run(brandFiles({ "de-DE": "GitHub " }), { keepOriginal: [keepEntry()] });
    expect(rulesOf(issues)).toEqual([
      "same-as-en-US@fr-FR",
      "same-as-en-US@de-DE",
      "keep-original-mismatch@de-DE",
    ]);
  });

  it("该语种缺这个 key：报 mismatch（缺 key 本身另由规则 A 报）", () => {
    const files = brandFiles();
    delete files["de-DE"].common.brand;
    const issues = run(files, { keepOriginal: [keepEntry()] });
    expect(only(issues, RULE.MISSING_KEY)).toHaveLength(1);
    expect(only(issues, RULE.KEEP_ORIGINAL_MISMATCH)[0].hint).toMatch(/当前译文 （不存在）/);
  });
});

describe("② 登记过期", () => {
  it("key 在 zh-CN 中已不存在：报 keep-original-stale", () => {
    const issues = run(brandFiles(), { keepOriginal: [keepEntry({ key: "gone" })] });
    const stale = only(issues, RULE.KEEP_ORIGINAL_STALE);
    expect(rulesOf(stale)).toEqual(["keep-original-stale@de-DE"]);
    expect(stale[0]).toMatchObject({ ns: "common", key: "gone" });
    expect(stale[0].hint).toMatch(/key 在 zh-CN 中已不存在/);
  });

  it("basis（en-US）的当前值已不等于登记的 value：报 stale，且不再放行", () => {
    const files = brandFiles({ "en-US": "GitHub Enterprise", "fr-FR": "GitHub Enterprise" });
    const issues = run(files, { keepOriginal: [keepEntry()] });
    expect(rulesOf(issues)).toEqual(["same-as-en-US@fr-FR", "keep-original-stale@de-DE"]);
    expect(issues[1].hint).toMatch(
      /basis en-US 当前值 "GitHub Enterprise" 与登记的 value "GitHub"/,
    );
  });

  it("basis（zh-CN）改了、译文也跟着改：stale 与 mismatch 都报", () => {
    const files = withValues("common", "save", { "zh-CN": "储存", "ja-JP": "储存" });
    const keepOriginal = [
      keepEntry({ locale: "ja-JP", key: "save", value: "保存", basis: KEEP_ORIGINAL_BASIS.ZH_CN }),
    ];
    expect(rulesOf(run(files, { keepOriginal }))).toEqual([
      "same-as-zh-CN@ja-JP",
      "keep-original-stale@ja-JP",
      "keep-original-mismatch@ja-JP",
    ]);
  });
});

describe("③ 没有登记的 same-as 照常拦截", () => {
  it("登记了别的语种、别的 key，都不影响这一条", () => {
    const slack = { "en-US": "Slack", "es-ES": "Slack" };
    const files = withValues("common", "other", slack, brandFiles());
    expect(rulesOf(run(files))).toEqual([
      "same-as-en-US@es-ES",
      "same-as-en-US@fr-FR",
      "same-as-en-US@de-DE",
    ]);
    const keepOriginal = [keepEntry({ locale: "es-ES", key: "other", value: "Slack" })];
    expect(rulesOf(run(files, { keepOriginal }))).toEqual([
      "same-as-en-US@fr-FR",
      "same-as-en-US@de-DE",
    ]);
  });
});

describe("④ reason_category 必填且只能取枚举值", () => {
  it("缺 reason_category：报 keep-original-invalid，该条不生效", () => {
    const missing = keepEntry();
    delete missing.reason_category;
    const issues = run(brandFiles(), { keepOriginal: [missing] });
    expect(rulesOf(issues)).toEqual([
      "same-as-en-US@fr-FR",
      "same-as-en-US@de-DE",
      "keep-original-invalid@de-DE",
    ]);
    expect(issues[2]).toMatchObject({ ns: "common", key: "brand" });
    expect(issues[2].hint).toMatch(/缺少 reason_category，取值：brand（品牌名）/);
  });

  it("值不在枚举里：报 keep-original-invalid", () => {
    const issues = run(brandFiles(), {
      keepOriginal: [keepEntry({ reason_category: "marketing" })],
    });
    expect(rulesOf(only(issues, RULE.KEEP_ORIGINAL_INVALID))).toEqual([
      "keep-original-invalid@de-DE",
    ]);
    expect(only(issues, RULE.KEEP_ORIGINAL_INVALID)[0].hint).toMatch(/"marketing" 不在枚举里/);
    expect(only(issues, RULE.SAME_AS_EN_US)).toHaveLength(2);
  });

  it("枚举里的每个值都接受，且都有中文说明", () => {
    for (const category of Object.values(KEEP_ORIGINAL_REASON)) {
      expect(keepEntryProblems(keepEntry({ reason_category: category }))).toEqual([]);
      expect(KEEP_ORIGINAL_REASON_LABEL[category]).toBeTruthy();
    }
  });
});

describe("结构校验", () => {
  it("顶层不是数组", () => {
    const issues = inspectKeepOriginal({ entries: [] }).issues;
    expect(rulesOf(issues)).toEqual(["keep-original-invalid@keep-original"]);
    expect(issues[0].hint).toMatch(/顶层必须是数组/);
  });

  it("未知字段、通配 key、语种不在清单、basis 是自己、note 不是字符串、重复条目", () => {
    const hints = inspectKeepOriginal([
      keepEntry({ extra: 1 }),
      keepEntry({ key: "brand.*" }),
      keepEntry({ locale: "zh-CN", basis: KEEP_ORIGINAL_BASIS.EN_US }),
      keepEntry({ locale: "en-US", basis: KEEP_ORIGINAL_BASIS.EN_US }),
      keepEntry({ note: 1 }),
      keepEntry({ value: " " }),
      keepEntry({ note: "官方品牌写法" }),
      keepEntry(),
    ]).issues.map((i) => i.hint);
    expect(hints).toEqual([
      expect.stringMatching(/\[0\] 未知字段 extra/),
      expect.stringMatching(/\[1\] key 不允许通配/),
      expect.stringMatching(/\[2\] locale "zh-CN" 不在 I18N_PARITY_LOCALES 中/),
      expect.stringMatching(/\[3\] basis 不能是 locale 自己/),
      expect.stringMatching(/\[4\] note 必须是字符串/),
      expect.stringMatching(/\[5\] value 必须是非空的完整值/),
      expect.stringMatching(/\[7\] 与前面的条目重复/),
    ]);
  });
});

describe("读文件", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  it("从临时夹具目录读登记册（容忍 BOM），交给门禁逐条校验", () => {
    dir = mkdtempSync(join(tmpdir(), "i18n-keep-original-"));
    const path = join(dir, KEEP_ORIGINAL_FILE);
    writeFileSync(path, `\uFEFF${JSON.stringify([keepEntry()])}`, "utf8");
    const keepOriginal = loadKeepOriginal(path);
    expect(keepOriginal).toEqual([keepEntry()]);
    expect(rulesOf(run(baseFiles(), { keepOriginal }))).toEqual(["keep-original-stale@de-DE"]);
  });
});
