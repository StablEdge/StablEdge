/**
 * 发版前 i18n 门禁编排（i18n-release-gates.mjs）的单测：执行函数用桩，不真正跑 npm，也不打包。
 */
import { describe, expect, it } from "vitest";
import { RELEASE_I18N_GATES, runReleaseI18nGates } from "./i18n-release-gates.mjs";

describe("发版前 i18n 门禁", () => {
  it("依次跑 check:i18n-keys、check:i18n-complete，全部通过返回 null", () => {
    const ran = [];
    expect(runReleaseI18nGates((s) => (ran.push(s), 0))).toBeNull();
    expect(ran).toEqual(["check:i18n-keys", "check:i18n-complete"]);
    expect(RELEASE_I18N_GATES.map((g) => g.script)).toEqual(ran);
  });

  it("第一个门禁失败就停，报错点名门禁、退出码与复现命令", () => {
    const ran = [];
    const failure = runReleaseI18nGates((s) => (ran.push(s), 1));
    expect(ran).toEqual(["check:i18n-keys"]);
    expect(failure.gate.script).toBe("check:i18n-keys");
    expect(failure.message).toMatch(/check:i18n-keys 未通过（退出码 1），已中止打包/);
    expect(failure.message).toMatch(/npm run check:i18n-keys/);
  });

  it("check:i18n-complete 失败（含进程异常、退出码为 null）同样中止", () => {
    const failure = runReleaseI18nGates((s) => (s === "check:i18n-complete" ? null : 0));
    expect(failure.gate.script).toBe("check:i18n-complete");
    expect(failure.message).toMatch(/npm run check:i18n-complete/);
    expect(failure.message).toMatch(/--summary/);
  });
});
