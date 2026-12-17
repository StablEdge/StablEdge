import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThemePayload } from "../../../generated/commands";
import { createCrashGuard, type CrashGuardStorage } from "./crashGuard";
import { THEME_CACHE_MAX_BYTES, serializeThemeCache } from "./themeFirstFrameCache";
import {
  REGION_BLUR_MAX,
  REGION_OPACITY_MIN,
  REGION_VEIL_FLOOR,
  REGION_VEIL_MAX,
  buildRegionCss,
  effectiveVeil,
  normalizeRegion,
  normalizeRegions,
} from "./themeRegions";

function payload(tokens: ThemePayload["manifest"]["tokens"]): ThemePayload {
  return {
    themeId: "t0123456789abcdef",
    revision: 3,
    manifest: { format: "sdt", schemaVersion: 1, name: {}, description: {}, regions: {}, tokens },
    assets: [],
  } as unknown as ThemePayload;
}

function memoryStorage(): CrashGuardStorage & { value: string | null } {
  const store = {
    value: null as string | null,
    get: () => store.value,
    set: (v: string) => {
      store.value = v;
    },
    remove: () => {
      store.value = null;
    },
  };
  return store;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("区块背景", () => {
  it("取值夹到允许范围，面纱不低于区块下限", () => {
    const r = normalizeRegion("conversation", {
      image: "h",
      opacity: 0.01,
      blur: 99,
      veil: 0.1,
      focusX: 150,
      focusY: -3,
    } as never);
    expect(r.opacity).toBe(REGION_OPACITY_MIN);
    expect(r.blur).toBe(REGION_BLUR_MAX);
    expect(r.veil).toBe(REGION_VEIL_FLOOR.conversation);
    expect(r.focusX).toBe(100);
    expect(r.focusY).toBe(0);
    expect(r.fit).toBe("cover");
    expect(normalizeRegion("app", { image: "h", veil: 2 } as never).veil).toBe(REGION_VEIL_MAX);
  });

  it("只留开放区块且带图片的项", () => {
    const out = normalizeRegions({
      app: { image: "a" },
      editor: { image: "e" },
      page: { image: "p" },
      terminal: {},
    } as never);
    expect(out.map((r) => r.region)).toEqual(["app"]);
  });

  it("不透明度并进面纱：1 - o(1 - v)", () => {
    expect(effectiveVeil({ opacity: 1, veil: 0.6 })).toBeCloseTo(0.6);
    expect(effectiveVeil({ opacity: 0.5, veil: 0.6 })).toBeCloseTo(0.8);
  });

  it("样式挂在极简态守卫下，面板把 --surface 换成透明，窗口背板不换", () => {
    const panel = buildRegionCss(normalizeRegion("file", { image: "h" } as never), "blob:x");
    expect(panel).toContain(
      ':root:not(.se-clean-mode) .workspace-pane[data-workspace-pane-kind="file"]',
    );
    expect(panel).toContain('url("blob:x")');
    expect(panel).toContain("--surface: transparent");
    const app = buildRegionCss(normalizeRegion("app", { image: "h" } as never), "blob:y");
    expect(app).toContain(".se-app-frame");
    expect(app).not.toContain("--surface: transparent");
  });
});

describe("首帧缓存", () => {
  it("只存 token 与字号偏移", () => {
    const raw = serializeThemeCache(payload({ light: { "--surface": "#fff" }, dark: {} } as never));
    expect(raw).not.toBeNull();
    const value = JSON.parse(raw ?? "{}");
    expect(value).toMatchObject({ v: 1, themeId: "t0123456789abcdef", revision: 3 });
    expect(Object.keys(value).sort()).toEqual(["revision", "themeId", "tokens", "typeOffset", "v"]);
  });

  it("超过 16 KB 不存", () => {
    const light: Record<string, string> = {};
    for (let i = 0; i < 800; i += 1) light[`--token-${i}`] = "#123456";
    const raw = serializeThemeCache(payload({ light, dark: {} } as never));
    expect(JSON.stringify({ light }).length).toBeGreaterThan(THEME_CACHE_MAX_BYTES);
    expect(raw).toBeNull();
  });
});

describe("启动崩溃保护", () => {
  it("连续两次套完没退膛，第三次启动触发并清零", () => {
    const storage = memoryStorage();
    const guard = () => createCrashGuard(storage, { onPageHide: () => {} });
    guard().arm(); // 第一次启动套上主题，随后崩溃
    expect(guard().evaluate()).toBe(false); // 第二次启动：记一次
    guard().arm(); // 又崩
    expect(guard().evaluate()).toBe(true); // 第三次启动：触发
    expect(storage.value).toBeNull();
  });

  it("10 秒内没出事自动退膛，计数清零", () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const first = createCrashGuard(storage, { onPageHide: () => {} });
    first.arm();
    expect(createCrashGuard(storage).evaluate()).toBe(false); // 记一次
    const second = createCrashGuard(storage, { onPageHide: () => {} });
    second.arm();
    vi.advanceTimersByTime(10_000);
    expect(storage.value).toBeNull();
    expect(createCrashGuard(storage).evaluate()).toBe(false);
  });

  it("正常关窗（pagehide）退膛", () => {
    const storage = memoryStorage();
    let hide: () => void = () => {};
    const guard = createCrashGuard(storage, { onPageHide: (l) => (hide = l) });
    guard.arm();
    hide();
    expect(storage.value).toBeNull();
  });

  it("存储坏了不抛", () => {
    const guard = createCrashGuard({
      get: () => "{bad",
      set: () => {
        throw new Error("full");
      },
      remove: () => {
        throw new Error("full");
      },
    });
    expect(() => guard.arm()).not.toThrow();
    expect(guard.evaluate()).toBe(false);
    guard.disarm();
  });
});
