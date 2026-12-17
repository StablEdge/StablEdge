// Q-99 网页基址：拼网页端根路径 `<基址>/`（网页端无独立登录 / 实名路由）；空值、占位、非 http(s) 一律无效（按钮不显示）。
import { beforeEach, describe, expect, it, vi } from "vitest";

const registry = vi.hoisted(() => ({
  active: null as { webUrl?: string } | null,
}));

vi.mock("./serverRegistry", () => ({
  getActiveServer: () => registry.active,
}));

import {
  WEB_PORTAL_ENTRY_PATH,
  normalizeWebBaseUrl,
  resolveWebEntryUrl,
  webEntryUrlFrom,
} from "./webPortal";

/** 与 scripts/check-release-servers.mjs::WEB_URL_PLACEHOLDER、servers.*.json.example 一致。 */
const WEB_URL_PLACEHOLDER = "__FILL_WEB_URL__";
const WEB_BASE = "https://web.stableisland.example";

beforeEach(() => {
  registry.active = null;
});

describe("webPortal", () => {
  it("入口路径是根路径 /（未登录先进登录页，登录后自动弹实名框）", () => {
    expect(WEB_PORTAL_ENTRY_PATH).toBe("/");
  });

  it("拼出 <基址>/，末尾多个斜杠与首尾空白被规整，不带 /login", () => {
    expect(webEntryUrlFrom(WEB_BASE)).toBe(`${WEB_BASE}/`);
    expect(webEntryUrlFrom(`${WEB_BASE}/`)).toBe(`${WEB_BASE}/`);
    expect(webEntryUrlFrom(`  ${WEB_BASE}//  `)).toBe(`${WEB_BASE}/`);
    expect(webEntryUrlFrom(`${WEB_BASE}///`)).toBe(`${WEB_BASE}/`);
    expect(webEntryUrlFrom("http://web.test.example:8080/app")).toBe(
      "http://web.test.example:8080/app/",
    );
    expect(webEntryUrlFrom(WEB_BASE)).not.toContain("/login");
  });

  it("空值、占位、非 http(s)、带查询串或片段都无效", () => {
    for (const raw of [
      undefined,
      null,
      "",
      "   ",
      WEB_URL_PLACEHOLDER,
      "web.stableisland.example",
      "ftp://web.stableisland.example",
      "javascript:alert(1)",
      `${WEB_BASE}/?from=desktop`,
      `${WEB_BASE}/#login`,
    ]) {
      expect(normalizeWebBaseUrl(raw), String(raw)).toBeNull();
      expect(webEntryUrlFrom(raw), String(raw)).toBeNull();
    }
  });

  it("resolveWebEntryUrl 取当前服务器条目的 webUrl，打开根路径", () => {
    registry.active = { webUrl: WEB_BASE };
    expect(resolveWebEntryUrl()).toBe(`${WEB_BASE}/`);
  });

  it("没有当前服务器、条目没有 webUrl 或是占位时为 null", () => {
    expect(resolveWebEntryUrl()).toBeNull();
    registry.active = {};
    expect(resolveWebEntryUrl()).toBeNull();
    registry.active = { webUrl: "" };
    expect(resolveWebEntryUrl()).toBeNull();
    registry.active = { webUrl: WEB_URL_PLACEHOLDER };
    expect(resolveWebEntryUrl()).toBeNull();
  });
});
