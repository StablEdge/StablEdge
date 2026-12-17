/**
 * `@` 同事候选请求：新路径与 limit、三种响应形状 + 未知形状、个人账号不请求、失败只记状态码。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ getEnterprise: vi.fn() }));
vi.mock("../../api/client", () => ({ apiClient: api }));
const auth = vi.hoisted(() => ({
  getEnterpriseToken: vi.fn<() => string | null>(),
  isPersonalSession: vi.fn<() => boolean>(() => false),
}));
vi.mock("../../api/auth", () => ({ authManager: auth }));
const log = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../../platform/log", () => ({ logger: log }));

import {
  colleagueDisplayName,
  colleaguesRequestPath,
  envelopeFailureCode,
  fetchColleagueList,
  parseColleagueResponse,
  type ColleagueBrief,
} from "./colleagueMentions";
import { COLLEAGUES_LIMIT, COLLEAGUES_PATH } from "./constants";

const ALICE: ColleagueBrief = {
  user_uuid: "u-alice",
  company_user_uuid: "cu-alice",
  username: "alice",
  real_name: "爱丽丝",
  department_name: "研发部",
};
const BOB: ColleagueBrief = {
  user_uuid: "u-bob",
  company_user_uuid: "cu-bob",
  username: "bob",
  real_name: "",
};

describe("colleaguesRequestPath", () => {
  it("走 /colleagues，keyword 编码，limit 默认 20", () => {
    expect(COLLEAGUES_PATH).toBe("/colleagues");
    expect(COLLEAGUES_LIMIT).toBe(20);
    expect(colleaguesRequestPath("张 三")).toBe(
      `/colleagues?keyword=${encodeURIComponent("张 三")}&limit=20`,
    );
    expect(colleaguesRequestPath("a", 5)).toBe("/colleagues?keyword=a&limit=5");
  });
});

describe("parseColleagueResponse", () => {
  it("UB 信封 {code:0, data:{items, truncated}} 是首选形状", () => {
    expect(
      parseColleagueResponse({ code: 0, message: "ok", data: { items: [ALICE], truncated: true } }),
    ).toEqual({ items: [ALICE], truncated: true });
  });

  it("truncated 只从 items 所在层读，外层的 truncated 不算", () => {
    expect(
      parseColleagueResponse({ code: 0, truncated: true, data: { items: [ALICE] } }).truncated,
    ).toBe(false);
    expect(parseColleagueResponse({ truncated: true, data: [ALICE] }).truncated).toBe(false);
  });

  it("信封 data.items 优先于顶层 items", () => {
    expect(parseColleagueResponse({ items: [BOB], data: { items: [ALICE] } }).items).toEqual([
      ALICE,
    ]);
  });

  it("顶层 items，并读出 truncated", () => {
    expect(parseColleagueResponse({ items: [ALICE], truncated: true })).toEqual({
      items: [ALICE],
      truncated: true,
    });
  });

  it("兼容 data 数组", () => {
    expect(parseColleagueResponse({ data: [ALICE, BOB] })).toEqual({
      items: [ALICE, BOB],
      truncated: false,
    });
  });

  it("兼容裸数组", () => {
    expect(parseColleagueResponse([BOB])).toEqual({ items: [BOB], truncated: false });
  });

  it("未知形状当空列表，不抛异常；缺 username 的条目丢弃", () => {
    expect(parseColleagueResponse({ data: { list: [ALICE] } })).toEqual({
      items: [],
      truncated: false,
    });
    expect(parseColleagueResponse(null)).toEqual({ items: [], truncated: false });
    expect(parseColleagueResponse("oops")).toEqual({ items: [], truncated: false });
    expect(parseColleagueResponse({ items: [{ user_uuid: "x" }, ALICE, 3] }).items).toEqual([
      ALICE,
    ]);
  });
});

describe("envelopeFailureCode", () => {
  it("code 缺失或为成功码时为 null，其余返回 code", () => {
    expect(envelopeFailureCode({ code: 0, data: { items: [] } })).toBeNull();
    expect(envelopeFailureCode({ items: [] })).toBeNull();
    expect(envelopeFailureCode([ALICE])).toBeNull();
    expect(envelopeFailureCode({ code: 4031, message: "x", data: null })).toBe("4031");
  });
});

describe("colleagueDisplayName", () => {
  it("real_name → nickname → username", () => {
    expect(colleagueDisplayName(ALICE)).toBe("爱丽丝");
    expect(colleagueDisplayName({ ...BOB, nickname: "小鲍" })).toBe("小鲍");
    expect(colleagueDisplayName(BOB)).toBe("bob");
  });
});

describe("fetchColleagueList", () => {
  beforeEach(() => {
    api.getEnterprise.mockReset();
    auth.getEnterpriseToken.mockReset();
    log.warn.mockReset();
  });

  it("有企业 token 时用 getEnterprise 请求新路径", async () => {
    auth.getEnterpriseToken.mockReturnValue("ent");
    api.getEnterprise.mockResolvedValue({ items: [ALICE], truncated: false });
    await expect(fetchColleagueList("al")).resolves.toEqual({
      status: "ok",
      items: [ALICE],
      truncated: false,
    });
    expect(api.getEnterprise).toHaveBeenCalledWith("/colleagues?keyword=al&limit=20");
  });

  it("信封响应解出 data.items 与 truncated", async () => {
    auth.getEnterpriseToken.mockReturnValue("ent");
    api.getEnterprise.mockResolvedValue({
      code: 0,
      message: "ok",
      data: { items: [ALICE], truncated: true },
    });
    await expect(fetchColleagueList("al")).resolves.toEqual({
      status: "ok",
      items: [ALICE],
      truncated: true,
    });
  });

  it("信封 code 非成功码：返回 failed，warn 只带业务码，不带 message", async () => {
    auth.getEnterpriseToken.mockReturnValue("ent");
    api.getEnterprise.mockResolvedValue({ code: 4031, message: "secret detail", data: null });
    await expect(fetchColleagueList("al")).resolves.toEqual({ status: "failed" });
    expect(log.warn).toHaveBeenCalledWith(expect.any(String), { code: "4031" });
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain("secret detail");
  });

  it("个人账号（无企业 token）不发请求，返回 unavailable", async () => {
    auth.getEnterpriseToken.mockReturnValue(null);
    await expect(fetchColleagueList("al")).resolves.toEqual({ status: "unavailable" });
    expect(api.getEnterprise).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("个人身份（Q-305）即使拿得到 token 也不请求", async () => {
    auth.getEnterpriseToken.mockReturnValue("t");
    auth.isPersonalSession.mockReturnValueOnce(true);
    await expect(fetchColleagueList("al")).resolves.toEqual({ status: "unavailable" });
    expect(api.getEnterprise).not.toHaveBeenCalled();
  });

  it("请求失败返回 failed，warn 只带状态码，不带 token / 响应体", async () => {
    auth.getEnterpriseToken.mockReturnValue("secret-enterprise-token");
    api.getEnterprise.mockRejectedValue(new Error('{"detail":"boom body"} (HTTP 503)'));
    await expect(fetchColleagueList("")).resolves.toEqual({ status: "failed" });
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(expect.any(String), { status: "503" });
    const logged = JSON.stringify(log.warn.mock.calls);
    expect(logged).not.toContain("secret-enterprise-token");
    expect(logged).not.toContain("boom body");
  });
});
