import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", () => ({ apiClient: { getAgent: vi.fn() } }));
vi.mock("../platform/invoke", () => ({ invokeCmd: vi.fn() }));

import { useModelStore } from "./modelStore";
import {
  consumeCatalogRefreshDue,
  MODEL_CATALOG_FOCUS_REFRESH_MIN_INTERVAL_MS,
  MODEL_CATALOG_STALE_MS,
  noteCatalogLoaded,
  noteWindowFocused,
  resetModelCatalogRefreshForTests,
  watchModelCatalogFreshness,
} from "./modelCatalogRefresh";

const T0 = 1_000_000_000;

beforeAll(() => {
  useModelStore.setState({ catalogStatus: "idle", loading: false });
  watchModelCatalogFreshness();
});

beforeEach(() => {
  resetModelCatalogRefreshForTests();
});

describe("consumeCatalogRefreshDue", () => {
  it("leaves a never-loaded catalog to the send gate's own handling", () => {
    expect(consumeCatalogRefreshDue(T0 + MODEL_CATALOG_STALE_MS * 2)).toBe(false);
  });

  it("is not due for a fresh catalog", () => {
    noteCatalogLoaded(T0);
    expect(consumeCatalogRefreshDue(T0 + MODEL_CATALOG_STALE_MS - 1)).toBe(false);
  });

  it("is due once the catalog is stale, then not again within the min interval", () => {
    noteCatalogLoaded(T0);
    const now = T0 + MODEL_CATALOG_STALE_MS;
    expect(consumeCatalogRefreshDue(now)).toBe(true);
    // 刷新失败（成功时刻没变）也不让每次发送都等一遍。
    expect(consumeCatalogRefreshDue(now + 1)).toBe(false);
    expect(consumeCatalogRefreshDue(now + MODEL_CATALOG_FOCUS_REFRESH_MIN_INTERVAL_MS)).toBe(true);
  });

  it("is due after the window regains focus a while after the last load", () => {
    noteCatalogLoaded(T0);
    const focusedAt = T0 + MODEL_CATALOG_FOCUS_REFRESH_MIN_INTERVAL_MS;
    noteWindowFocused(focusedAt);
    expect(consumeCatalogRefreshDue(focusedAt + 1)).toBe(true);
    // 焦点标记只消费一次。
    expect(
      consumeCatalogRefreshDue(focusedAt + MODEL_CATALOG_FOCUS_REFRESH_MIN_INTERVAL_MS + 1),
    ).toBe(false);
  });

  it("ignores a focus right after a load", () => {
    noteCatalogLoaded(T0);
    noteWindowFocused(T0 + 1);
    expect(consumeCatalogRefreshDue(T0 + MODEL_CATALOG_FOCUS_REFRESH_MIN_INTERVAL_MS)).toBe(false);
  });

  it("records the time of every successful catalog load", () => {
    const now = Date.now();
    useModelStore.setState({ loading: true });
    useModelStore.setState({ loading: false, catalogStatus: "ready" });
    expect(consumeCatalogRefreshDue(now + MODEL_CATALOG_STALE_MS - 1_000)).toBe(false);
    expect(consumeCatalogRefreshDue(now + MODEL_CATALOG_STALE_MS + 1_000)).toBe(true);
  });
});
