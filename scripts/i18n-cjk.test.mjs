/**
 * 汉字残留检查（i18n-cjk.mjs）的单测。纯逻辑，不读真实 locale。
 * 例外取自唯一例外表 i18n-complete-allow.json 的 cjk-residue 条目（与 check-i18n-cjk 同一个视图）。
 */
import { describe, expect, it } from "vitest";
import {
  cjkAllowIssues,
  cjkResidue,
  cjkRuns,
  hasCjk,
  isCjkAllowed,
  isSimplifiedOnly,
  scanLocaleCjk,
  simplifiedRuns,
} from "./i18n-cjk.mjs";
import { cjkAllowView, loadCompleteAllow } from "./i18n-complete-allow.mjs";

const allow = cjkAllowView(loadCompleteAllow());
const LANG_ZH_CN = ["settings", "general.language.option.zh-CN", "简体中文"];
const LANG_ZH_TW = ["settings", "general.language.option.zh-TW", "繁體中文"];
const LANG_ZH_HK = ["settings", "general.language.option.zh-HK", "香港繁體"];
const LANG_JA_JP = ["settings", "general.language.option.ja-JP", "日本語"];
const residue = (locale, ns, key, value) => cjkResidue({ allow, locale, ns, key, value });

describe("汉字判定", () => {
  it("基本区与扩展 A 区算汉字；假名、韩文、全角标点不算", () => {
    expect(hasCjk("In联调gruppe")).toBe(true);
    expect(hasCjk("\u3400")).toBe(true);
    expect(hasCjk("연동 그룹")).toBe(false);
    expect(hasCjk("カタカナ")).toBe(false);
    expect(hasCjk("（）、。")).toBe(false);
    expect(cjkRuns("แพ็กเกจไม่包含ค่า撤回 撤回")).toEqual(["包含", "撤回"]);
  });
});

describe("残留汉字被拦", () => {
  it("th 的「撤回」、ko / de 的「联调组」都报出来", () => {
    expect(residue("th-TH", "colleagueShare", "viewer.revoke", "撤回")).toEqual(["撤回"]);
    expect(residue("ko-KR", "workspace", "sidebar.x", "联调组으로 변환")).toEqual(["联调组"]);
    expect(residue("de-DE", "workspace", "sidebar.y", "In联调gruppe umwandeln")).toEqual(["联调"]);
  });

  it("扫描全部 key，不限 A～E 范围", () => {
    const hits = scanLocaleCjk({
      allow,
      locale: "th-TH",
      localeFiles: {
        kb: { "plugins.credentials.previewHint": "แพ็กเกจไม่包含ค่า", ok: "ปกติ" },
        settings: { "general.language.option.zh-CN": "简体中文" },
      },
    });
    expect(hits).toEqual([
      {
        locale: "th-TH",
        id: "kb:plugins.credentials.previewHint",
        runs: ["包含"],
        value: "แพ็กเกจไม่包含ค่า",
      },
    ]);
  });
});

describe("登记的例外", () => {
  it("登记的语言名通过", () => {
    expect(residue("de-DE", ...LANG_ZH_CN)).toBeNull();
    expect(residue("ar-EG", ...LANG_ZH_TW)).toBeNull();
    expect(residue("en-US", ...LANG_ZH_CN)).toBeNull();
    expect(residue("fr-FR", ...LANG_ZH_HK)).toBeNull();
    expect(residue("th-TH", ...LANG_JA_JP)).toBeNull();
  });

  it("只认 key + 完整值：换 key 或改值都不放行", () => {
    expect(residue("de-DE", "settings", "general.language.option.de-DE", "简体中文")).toEqual([
      "简体中文",
    ]);
    expect(
      residue("de-DE", "settings", "general.language.option.zh-CN", "简体中文 (China)"),
    ).toEqual(["简体中文"]);
    expect(isCjkAllowed(allow, "settings", "general.language.option.zh-CN", "简体")).toBe(false);
  });

  it("例外数据结构：每条都有 ns:key、含汉字的完整值和理由", () => {
    expect(cjkAllowIssues(allow)).toEqual([]);
    expect(allow.entries.map((e) => e.key)).toEqual([
      "settings:general.language.option.zh-CN",
      "settings:general.language.option.zh-TW",
      "settings:general.language.option.zh-HK",
      "settings:general.language.option.ja-JP",
    ]);
    const issues = cjkAllowIssues({
      entries: [
        { key: "nokey", value: "x", reason: "" },
        { key: "a:b", value: "中", reason: "r" },
        { key: "a:b", value: "中", reason: "r" },
      ],
    }).join("\n");
    expect(issues).toMatch(/ns:key/);
    expect(issues).toMatch(/含汉字的完整值/);
    expect(issues).toMatch(/reason/);
    expect(issues).toMatch(/重复/);
  });
});

describe("中文语种不扫", () => {
  it("zh-CN、zh-TW、zh-HK 含汉字是正常的", () => {
    expect(residue("zh-CN", "colleagueShare", "viewer.revoke", "撤回")).toBeNull();
    expect(residue("zh-TW", "colleagueShare", "viewer.revoke", "撤回")).toBeNull();
    expect(residue("zh-HK", "colleagueShare", "viewer.revoke", "撤回")).toBeNull();
    expect(scanLocaleCjk({ allow, locale: "zh-CN", localeFiles: { a: { b: "联调组" } } })).toEqual(
      [],
    );
  });
});

describe("ja-JP：允许日文汉字，只拦简体中文专用字形", () => {
  it("日文正常句通过（含与简体同形的新字体：国、学、数、状、号、来、会…）", () => {
    const sentences = [
      "フォーカスを終了しました。このセッションは通常のリモートコントロール会話に戻ります。",
      "国内の学校で声を書き写し、点数と状態を番号順に確認します（当日来会した人数）。",
      "設定を開く · 対象を選択 · 権限を表示 · ページを関じる · 発行時に連絡",
    ];
    for (const s of sentences) {
      expect(residue("ja-JP", "chat", "x", s)).toBeNull();
    }
    for (const ch of "状号来会国学声数写点当対発") expect(isSimplifiedOnly(ch)).toBe(false);
  });

  it("含简体残留的句子报错，连续的简体字合成一段", () => {
    for (const ch of "这们说对时过为发连选设页权库开关显") expect(isSimplifiedOnly(ch)).toBe(true);
    expect(residue("ja-JP", "settings", "x", "设定を开く")).toEqual(["设", "开"]);
    expect(residue("ja-JP", "chat", "y", "这个ページを显示します")).toEqual(["这", "显"]);
    expect(simplifiedRuns("他们说对。対応")).toEqual(["们说对"]);
    const hits = scanLocaleCjk({
      allow,
      locale: "ja-JP",
      localeFiles: { kb: { ok: "ナレッジベースを選択", bad: "ナレッジ库を选択" } },
    });
    expect(hits).toEqual([
      { locale: "ja-JP", id: "kb:bad", runs: ["库", "选"], value: "ナレッジ库を选択" },
    ]);
  });

  it("登记的语言名在 ja-JP 同样放行，换 key 不放行", () => {
    expect(residue("ja-JP", ...LANG_ZH_CN)).toBeNull();
    expect(residue("ja-JP", "settings", "general.language.option.ja-JP", "日本語")).toBeNull();
    expect(residue("ja-JP", "settings", "general.language.x", "简体中文")).toEqual(["简"]);
  });

  it("其他非 CJK 语言含汉字仍报错，日文新字体也不例外", () => {
    expect(residue("ko-KR", "chat", "x", "国家 설정")).toEqual(["国家"]);
    expect(residue("de-DE", "chat", "x", "Status 状態")).toEqual(["状態"]);
    expect(residue("en-US", "chat", "x", "Open 設定")).toEqual(["設定"]);
    expect(residue("th-TH", "settings", "general.language.option.ja-JP", "日本語")).toBeNull();
  });
});

describe("例外数据可注入", () => {
  it("换成空例外表后，语言名也会被拦", () => {
    const strict = { entries: [] };
    expect(
      cjkResidue({
        allow: strict,
        locale: "ko-KR",
        ns: LANG_ZH_CN[0],
        key: LANG_ZH_CN[1],
        value: LANG_ZH_CN[2],
      }),
    ).toEqual(["简体中文"]);
    expect(residue("ko-KR", ...LANG_ZH_CN)).toBeNull();
  });
});
