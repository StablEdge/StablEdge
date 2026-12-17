/**
 * StablEdge Me 的手机替同事执行模块表：不登记、不订阅同事卡，
 * 手机桥按密钥卡处理所有 need。不引用被剥模块这一条由 `check-me-strip` 守。
 */
import { describe, expect, it } from "vitest";
import { TEAM_PHONE_COLLEAGUE } from "./teamPhoneColleague";

describe("teamPhoneColleague（Me）", () => {
  it("没有同事卡：不订阅、任何 need 都不算同事卡、登记是空操作", () => {
    expect(TEAM_PHONE_COLLEAGUE.listenColleagueConfirmed).toBeNull();
    expect(TEAM_PHONE_COLLEAGUE.isColleagueCard("secret:q-1")).toBe(false);
    expect(() => TEAM_PHONE_COLLEAGUE.syncColleagueForms([])).not.toThrow();
    expect(() => TEAM_PHONE_COLLEAGUE.resetColleagueFormsForTest()).not.toThrow();
  });
});
