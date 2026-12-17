// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoginThemePayload, ThemeAssetInfo } from "../../../generated/commands";
import { STORAGE_KEY } from "../../../platform/storage";
import { getBrandLogo } from "../../../shared/ui/brandLogo";

const api = vi.hoisted(() => ({
  loginGet: vi.fn(),
  loginReset: vi.fn(),
  loginReadAsset: vi.fn(),
}));
vi.mock("../api/themeApi", () => ({ themeApi: api }));
vi.mock("../../../platform/windowIdentity", () => ({ isMainWindow: () => true }));

import {
  LOGIN_THEME_CACHE_MAX_BYTES,
  readLoginThemeCache,
  safeCssColor,
  serializeLoginThemeCache,
  writeLoginThemeCache,
} from "./loginThemeCache";
import {
  ensureLoginTheme,
  getLoginThemeSnapshot,
  reloadLoginTheme,
  resetLoginThemeRuntimeForTest,
} from "./loginThemeRuntime";
import { clampLoginVeil, LOGIN_VEIL_FLOOR, pickLoginVideo } from "./loginBackgroundPick";

function asset(hash: string, mime: string): ThemeAssetInfo {
  return { hash, mime, kind: "video", bytes: 10, file: `${hash}.bin` } as ThemeAssetInfo;
}

function loginPayload(extra: Partial<LoginThemePayload["manifest"]> = {}): LoginThemePayload {
  return {
    themeId: "t00000000000000aa",
    setAtMs: 42,
    assets: [],
    manifest: {
      format: "sdt",
      schemaVersion: 1,
      name: {},
      description: {},
      regions: {},
      splash: { background: { light: "#ffffff", dark: "#101010" } },
      login: { tokens: { light: { "--login-backdrop": "#eeeeee" }, dark: {} } },
      ...extra,
    },
  } as unknown as LoginThemePayload;
}

beforeEach(() => {
  localStorage.clear();
  api.loginGet.mockReset();
  api.loginReset.mockReset().mockResolvedValue(undefined);
  resetLoginThemeRuntimeForTest();
});

afterEach(() => {
  resetLoginThemeRuntimeForTest();
});

describe("登录页主题首帧缓存", () => {
  it("只存启动画面底色与登录页 token，读回一致", () => {
    writeLoginThemeCache(loginPayload());
    const cached = readLoginThemeCache();
    expect(cached).toMatchObject({
      themeId: "t00000000000000aa",
      setAtMs: 42,
      splashBackground: { light: "#ffffff", dark: "#101010" },
      tokens: { light: { "--login-backdrop": "#eeeeee" } },
    });
    writeLoginThemeCache(null);
    expect(localStorage.getItem(STORAGE_KEY.SE_LOGIN_THEME_CACHE_V1)).toBeNull();
  });

  it("超过 16 KB 不存", () => {
    const light: Record<string, string> = {};
    for (let i = 0; i < 800; i += 1) light[`--token-${i}`] = "#123456";
    const big = loginPayload({ login: { tokens: { light, dark: {} } } } as never);
    expect(serializeLoginThemeCache(big)).toBeNull();
    expect(JSON.stringify(light).length).toBeGreaterThan(LOGIN_THEME_CACHE_MAX_BYTES);
  });

  it("坏数据当作没有", () => {
    localStorage.setItem(STORAGE_KEY.SE_LOGIN_THEME_CACHE_V1, "{oops");
    expect(readLoginThemeCache()).toBeNull();
  });

  it("颜色不合法就不用", () => {
    expect(safeCssColor("#abc")).toBe("#abc");
    expect(safeCssColor("red; background: url(x)")).toBeNull();
    expect(safeCssColor(null)).toBeNull();
  });
});

describe("登录页背景", () => {
  it("遮罩不低于 0.3", () => {
    expect(clampLoginVeil(0)).toBe(LOGIN_VEIL_FLOOR);
    expect(clampLoginVeil(null)).toBe(LOGIN_VEIL_FLOOR);
    expect(clampLoginVeil(0.6)).toBe(0.6);
    expect(clampLoginVeil(3)).toBe(1);
  });

  it("两种视频都给时 mp4 优先，播不了的跳过", () => {
    const infos = new Map([
      ["w", asset("w", "video/webm")],
      ["m", asset("m", "video/mp4")],
    ]);
    const pool = {
      info: (hash: string | null | undefined) => (hash ? (infos.get(hash) ?? null) : null),
    };
    expect(pickLoginVideo(["w", "m"], pool, () => true)).toBe("m");
    expect(pickLoginVideo(["w", "m"], pool, (mime) => mime === "video/webm")).toBe("w");
    expect(pickLoginVideo(["w", "m"], pool, () => false)).toBeNull();
  });
});

describe("登录页主题运行时", () => {
  it("读到主题写缓存、登记 login 层标志位（没有 logo 时为空）", async () => {
    api.loginGet.mockResolvedValue(loginPayload());
    const snapshot = await ensureLoginTheme();
    expect(snapshot.status).toBe("ready");
    expect(snapshot.payload?.themeId).toBe("t00000000000000aa");
    expect(readLoginThemeCache()?.themeId).toBe("t00000000000000aa");
    expect(getBrandLogo("login")).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY.SE_LOGIN_THEME_CRASH_GUARD_V1)).not.toBeNull();
  });

  it("读失败当官方，删缓存并退膛", async () => {
    writeLoginThemeCache(loginPayload());
    api.loginGet.mockRejectedValue(new Error("boom"));
    const snapshot = await ensureLoginTheme();
    expect(snapshot.payload).toBeNull();
    expect(readLoginThemeCache()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEY.SE_LOGIN_THEME_CRASH_GUARD_V1)).toBeNull();
  });

  it("连续两次崩溃：第三次启动先 reset 回官方并标记 crashReset", async () => {
    localStorage.setItem(
      STORAGE_KEY.SE_LOGIN_THEME_CRASH_GUARD_V1,
      JSON.stringify({ armedAt: 1, count: 1 }),
    );
    api.loginGet.mockResolvedValue(null);
    const snapshot = await ensureLoginTheme();
    expect(api.loginReset).toHaveBeenCalledTimes(1);
    expect(snapshot.crashReset).toBe(true);
  });

  it("reload 重新读", async () => {
    api.loginGet.mockResolvedValueOnce(loginPayload()).mockResolvedValueOnce(null);
    await ensureLoginTheme();
    await reloadLoginTheme();
    expect(api.loginGet).toHaveBeenCalledTimes(2);
    expect(getLoginThemeSnapshot().payload).toBeNull();
  });
});
