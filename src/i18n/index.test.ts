import { beforeEach, describe, expect, it, vi } from "vitest";
import { SUPPORTED_LOCALES } from "./constants";

vi.mock("../platform/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}));

/**
 * 只用于下方 en-US 冷启动用例。它是本文件第一次 import("./index")，要转译全部语言包。
 * 基线在全量运行下本身就卡在 vitest 默认 5000ms 超时边缘（4225–4999ms，5 次失败 2 次），
 * kb.json 新增 key 后冷启动又变慢（5005–5022ms），故单独放宽；其余用例仍用默认超时。
 */
const COLD_START_IMPORT_TIMEOUT_MS = 15_000;

// 0.4.7 语言包又涨了一截，全量并发下冷转译连 15s 也撑破，后面几条用例跟着超时。收集阶段预热一次全部语言包，
// 各用例 resetModules 后只剩转译缓存命中；超时值不变（同 c880db4b2）。
await import("./index");

describe("initI18n", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it(
    "initI18n('en-US') 后 shell 文案为英文",
    async () => {
      const { initI18n, i18n } = await import("./index");
      await initI18n("en-US");
      expect(i18n.t("shell:titlebar.settings")).toBe("Settings");
      expect(i18n.t("help:menu.title")).toBe("Help");
      expect(i18n.t("usage-intro:action.skip")).toBe("Skip tour");
    },
    COLD_START_IMPORT_TIMEOUT_MS,
  );

  it("initI18n('zh-TW') 后 settings 文案为繁体", async () => {
    const { initI18n, i18n } = await import("./index");
    await initI18n("zh-TW");
    expect(i18n.t("settings:page.title")).toBe("設定");
  });

  it("initI18n('zh-HK') 后 settings 文案为香港繁体", async () => {
    const { initI18n, i18n } = await import("./index");
    await initI18n("zh-HK");
    expect(i18n.t("settings:page.title")).toBe("設定");
    expect(i18n.t("settings:general.language.option.zh-HK")).toBe("香港繁體");
  });

  it("initI18n('es-ES') 后 shell 文案为西语", async () => {
    const { initI18n, i18n } = await import("./index");
    await initI18n("es-ES");
    expect(i18n.t("shell:titlebar.settings")).toBe("Ajustes");
  });

  it("initI18n('fr-FR') 后 shell 文案为法语", async () => {
    const { initI18n, i18n } = await import("./index");
    await initI18n("fr-FR");
    expect(i18n.t("shell:titlebar.settings")).toBe("Paramètres");
  });

  it("initI18n('pt-BR') 后 shell 文案为葡语", async () => {
    const { initI18n, i18n } = await import("./index");
    await initI18n("pt-BR");
    expect(i18n.t("shell:titlebar.settings")).toBe("Configurações");
  });

  it("initI18n('de-DE') 后 shell 文案为德语", async () => {
    const { initI18n, i18n } = await import("./index");
    await initI18n("de-DE");
    expect(i18n.t("shell:titlebar.settings")).toBe("Einstellungen");
  });

  it("initI18n('ko-KR') 后 shell 文案为韩语", async () => {
    const { initI18n, i18n } = await import("./index");
    await initI18n("ko-KR");
    expect(i18n.t("shell:titlebar.settings")).toBe("설정");
  });

  it("initI18n('ja-JP') 后 shell 文案为日语", async () => {
    const { initI18n, i18n } = await import("./index");
    await initI18n("ja-JP");
    expect(i18n.t("shell:titlebar.settings")).toBe("設定");
  });

  it("initI18n('th-TH') 后 shell 文案为泰语", async () => {
    const { initI18n, i18n } = await import("./index");
    await initI18n("th-TH");
    expect(i18n.t("shell:titlebar.settings")).toBe("การตั้งค่า");
  });

  it("缺失的 key 优先显示调用方给的 defaultValue，而不是常量名", async () => {
    const { initI18n, i18n } = await import("./index");
    await initI18n("zh-CN");
    expect(i18n.t("settings:agent.notARealKey", { defaultValue: "兜底文案" })).toBe("兜底文案");
    expect(i18n.t("settings:agent.notARealKey")).toBe("agent.notARealKey");
  });

  it("沙箱联网分区的文案已进语言包（12-01 与页名统一，不再混用「沙盒」）", async () => {
    const { initI18n, i18n } = await import("./index");
    await initI18n("zh-CN");
    expect(i18n.t("settings:agent.sandboxNetwork.title")).toBe("Skill 脚本沙箱联网");
    await initI18n("en-US");
    expect(i18n.t("settings:agent.sandboxNetwork.title")).toBe("Skill script sandbox networking");
  });

  it("待办页总览页签写明「待我处理」并带件数", async () => {
    const { initI18n, i18n } = await import("./index");
    await initI18n("zh-CN");
    expect(i18n.t("pages:issues.list.view.overview", { count: 3 })).toBe("总览 · 待我处理 3");
    await initI18n("en-US");
    expect(i18n.t("pages:issues.list.view.overview", { count: 3 })).toBe("Overview · For me 3");
  });

  it("changeLocale 写入 ui.locale pref", async () => {
    const persist = vi.fn();
    const { changeLocale, i18n } = await import("./index");
    await changeLocale("en-US", persist);
    expect(i18n.language).toBe("en-US");
    expect(persist).toHaveBeenCalledWith("ui.locale", "en-US");
  });

  it("changeLocale(system) 持久化 system 并按 navigator 解析", async () => {
    const persist = vi.fn();
    const { changeLocale, i18n } = await import("./index");
    await changeLocale("system", persist);
    expect(persist).toHaveBeenCalledWith("ui.locale", "system");
    expect(SUPPORTED_LOCALES).toContain(i18n.language);
  });
});
