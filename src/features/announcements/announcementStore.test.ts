/**
 * 公告未读判定核心逻辑回归。
 *
 * 锁三条产品语义:
 * 1. 全新安装(无首装基线)→ 写基线并静默(unreadCount = 0);
 * 2. 老用户(已读指针低于最新公告)→ 高于指针的公告计入未读;
 * 3. 点开一条 → 已读指针推到 max(指针, 该版本);全部已读 → 推到最新。
 *    (原「打开面板即清零」按消息中心设计稿 11-03 第五节改为点开那一条才算已读。)
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCommandMock = vi.hoisted(() => vi.fn());
const getAppVersionInfoMock = vi.hoisted(() => vi.fn());
const prefs = vi.hoisted(() => ({ map: {} as Record<string, string> }));
const prefsSetMock = vi.hoisted(() =>
  vi.fn((key: string, value: string) => {
    prefs.map[key] = value;
  }),
);

vi.mock("../../platform/invoke", () => ({
  invokeCommand: invokeCommandMock,
  CommandError: { is: () => false },
}));

vi.mock("../../api/appInfo", () => ({
  getAppVersionInfo: getAppVersionInfoMock,
}));

vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn() },
}));

vi.mock("../../stores/uiPreferencesStore", () => ({
  useUiPreferences: {
    getState: () => ({ values: prefs.map, set: prefsSetMock }),
  },
}));

import {
  PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION,
  PREF_KEY_ANNOUNCE_LAST_SEEN_VERSION,
} from "./constants";
import { useAnnouncementStore } from "./announcementStore";

const CHANGELOG = [
  { version: "0.3.2-beta", body: "old" },
  { version: "0.3.3-beta", body: "new" },
];

beforeEach(() => {
  invokeCommandMock.mockReset();
  getAppVersionInfoMock.mockReset();
  prefsSetMock.mockClear();
  prefs.map = {};
  useAnnouncementStore.setState({
    initialized: false,
    status: "idle",
    entries: [],
    watermark: null,
    unreadCount: 0,
  });
  getAppVersionInfoMock.mockResolvedValue({
    version: "0.3.3-beta",
    build_unix: 0,
    platform: "test",
  });
  invokeCommandMock.mockResolvedValue(CHANGELOG);
});

describe("announcementStore.init", () => {
  it("全新安装写基线并静默", async () => {
    await useAnnouncementStore.getState().init();
    const s = useAnnouncementStore.getState();
    expect(s.unreadCount).toBe(0);
    expect(s.entries).toHaveLength(2);
    // 降序:最新在前。
    expect(s.entries[0].version).toBe("0.3.3-beta");
    expect(prefs.map[PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION]).toBe("0.3.3-beta");
    expect(prefs.map[PREF_KEY_ANNOUNCE_LAST_SEEN_VERSION]).toBe("0.3.3-beta");
    expect(s.status).toBe("ready");
    expect(s.watermark).toBe("0.3.3-beta");
  });

  it("老用户高于已读指针的公告计入未读", async () => {
    prefs.map[PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION] = "0.3.1-beta";
    prefs.map[PREF_KEY_ANNOUNCE_LAST_SEEN_VERSION] = "0.3.1-beta";
    await useAnnouncementStore.getState().init();
    expect(useAnnouncementStore.getState().unreadCount).toBe(2);
  });

  it("老用户已全部读过则无未读", async () => {
    prefs.map[PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION] = "0.3.0-beta";
    prefs.map[PREF_KEY_ANNOUNCE_LAST_SEEN_VERSION] = "0.3.3-beta";
    await useAnnouncementStore.getState().init();
    expect(useAnnouncementStore.getState().unreadCount).toBe(0);
  });

  it("已初始化后再次调用幂等不重复加载", async () => {
    await useAnnouncementStore.getState().init();
    invokeCommandMock.mockClear();
    await useAnnouncementStore.getState().init();
    expect(invokeCommandMock).not.toHaveBeenCalled();
  });
});

describe("announcementStore.init failure", () => {
  it("失败时置 error、不出红点,可再次 init 重试", async () => {
    invokeCommandMock.mockRejectedValueOnce(new Error("boom"));
    await useAnnouncementStore.getState().init();
    let s = useAnnouncementStore.getState();
    expect(s.status).toBe("error");
    expect(s.initialized).toBe(false);
    expect(s.unreadCount).toBe(0);

    await useAnnouncementStore.getState().init();
    s = useAnnouncementStore.getState();
    expect(s.status).toBe("ready");
    expect(s.entries).toHaveLength(2);
  });
});

// 需求变化(设计稿 11-03 第五节):原「打开面板把已读指针推到最新并清零未读」改为下面三条。
describe("announcementStore read marks", () => {
  async function initWithTwoUnread(): Promise<void> {
    prefs.map[PREF_KEY_ANNOUNCE_FIRST_INSTALL_VERSION] = "0.3.1-beta";
    prefs.map[PREF_KEY_ANNOUNCE_LAST_SEEN_VERSION] = "0.3.1-beta";
    await useAnnouncementStore.getState().init();
    expect(useAnnouncementStore.getState().unreadCount).toBe(2);
    prefsSetMock.mockClear();
  }

  it("点开旧的一条只推到该版本,更新的仍未读", async () => {
    await initWithTwoUnread();
    useAnnouncementStore.getState().markReleaseRead("0.3.2-beta");
    const s = useAnnouncementStore.getState();
    expect(s.unreadCount).toBe(1);
    expect(s.watermark).toBe("0.3.2-beta");
    expect(prefs.map[PREF_KEY_ANNOUNCE_LAST_SEEN_VERSION]).toBe("0.3.2-beta");
  });

  it("点开更旧的一条不会把指针拉低,也不重复写偏好", async () => {
    await initWithTwoUnread();
    useAnnouncementStore.getState().markReleaseRead("0.3.3-beta");
    prefsSetMock.mockClear();
    useAnnouncementStore.getState().markReleaseRead("0.3.2-beta");
    expect(useAnnouncementStore.getState().unreadCount).toBe(0);
    expect(prefs.map[PREF_KEY_ANNOUNCE_LAST_SEEN_VERSION]).toBe("0.3.3-beta");
    expect(prefsSetMock).not.toHaveBeenCalled();
  });

  it("全部已读把指针推到最新并清零未读", async () => {
    await initWithTwoUnread();
    useAnnouncementStore.getState().markAllReleasesRead();
    expect(useAnnouncementStore.getState().unreadCount).toBe(0);
    expect(prefs.map[PREF_KEY_ANNOUNCE_LAST_SEEN_VERSION]).toBe("0.3.3-beta");
  });

  it("未初始化时不写偏好", () => {
    useAnnouncementStore.getState().markReleaseRead("0.3.3-beta");
    useAnnouncementStore.getState().markAllReleasesRead();
    expect(prefsSetMock).not.toHaveBeenCalled();
  });
});
