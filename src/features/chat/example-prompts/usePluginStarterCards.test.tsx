import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

/** 只拦插件卡列表命令和插件生命周期订阅。 */
const host = vi.hoisted(() => ({
  cards: [] as unknown[],
  list: vi.fn<() => Promise<unknown>>(),
  lifecycle: null as (() => void) | null,
  unlisten: vi.fn<() => void>(),
}));
vi.mock("../../../platform/invoke", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../platform/invoke")>();
  const { CMD } = await import("../../../platform/commands");
  return {
    ...actual,
    invokeCmd: (...args: Parameters<typeof actual.invokeCmd>) =>
      args[0] === CMD.PLUGIN_STARTER_CARDS_LIST ? host.list() : actual.invokeCmd(...args),
  };
});
vi.mock("../../../platform/listen", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/listen")>()),
  listenPluginLifecycleEvent: (handler: () => void) => {
    host.lifecycle = handler;
    return Promise.resolve(host.unlisten);
  },
}));

import { PLUGIN_CARD_LIFECYCLE_REFETCH_MS } from "./pluginCardConstants";
import { starterCard } from "./pluginCardTestFixtures";
import { resetPluginStarterCardsCache, usePluginStarterCards } from "./usePluginStarterCards";

const FIRST = starterCard({ cardId: "first" });
const ADDED = starterCard({ pluginId: "com.example.mail", cardId: "inbox" });

async function mountWithSubscription() {
  const hook = renderHook(() => usePluginStarterCards(true));
  await waitFor(() => expect(hook.result.current).toHaveLength(1));
  await waitFor(() => expect(host.lifecycle).not.toBeNull());
  return hook;
}

beforeEach(() => {
  host.cards = [FIRST];
  host.lifecycle = null;
  host.list.mockReset();
  host.list.mockImplementation(() => Promise.resolve(host.cards));
  resetPluginStarterCardsCache();
});

afterEach(() => {
  resetPluginStarterCardsCache();
  vi.useRealTimers();
});

describe("usePluginStarterCards：插件装好或启停后立即生效", () => {
  it("开着的空白页收到生命周期事件后当场换上新列表", async () => {
    const { result } = await mountWithSubscription();
    host.cards = [FIRST, ADDED];
    act(() => host.lifecycle?.());
    await waitFor(() => expect(result.current).toHaveLength(2));
  });

  it("空白页没开着时也清缓存：下次一打开就是新列表，不用再开第二次", async () => {
    const first = await mountWithSubscription();
    first.unmount();
    host.cards = [FIRST, ADDED];
    act(() => host.lifecycle?.());
    const { result } = renderHook(() => usePluginStarterCards(true));
    await waitFor(() => expect(result.current).toHaveLength(2));
  });

  it("稍后补拉一次，接住刚冷启动的 Worker 给的动态卡；连续几条事件只补拉一次", async () => {
    await mountWithSubscription();
    vi.useFakeTimers();
    act(() => {
      host.lifecycle?.();
      host.lifecycle?.();
    });
    const afterEvents = host.list.mock.calls.length;
    act(() => vi.advanceTimersByTime(PLUGIN_CARD_LIFECYCLE_REFETCH_MS));
    expect(host.list.mock.calls.length).toBe(afterEvents + 1);
  });

  it("重置时退掉订阅", async () => {
    await mountWithSubscription();
    host.unlisten.mockClear();
    resetPluginStarterCardsCache();
    await waitFor(() => expect(host.unlisten).toHaveBeenCalled());
  });
});
