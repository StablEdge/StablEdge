import { beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_WORKSPACE_ERROR } from "../../generated/pluginWorkspaceProtocol";
import { CommandError } from "../../platform/invoke";
import { useAbilityFocusRequestStore } from "../../stores/abilityFocusRequestStore";
import type { AvailablePluginWorkspace } from "../plugin-workspace/pluginWorkspaceCatalog";
import { useSystemReminderStore } from "../system-reminders/systemReminderStore";
import { PLUGIN_ENTRY_NOTICE_I18N_KEY, PLUGIN_ENTRY_NOTICE_ID_PREFIX } from "./constants";

const openPluginWindow = vi.hoisted(() => vi.fn());
const storeOpen = vi.hoisted(() => vi.fn(async () => "leaf"));

vi.mock("../../platform/pluginWindows", () => ({ openPluginWindow }));
vi.mock("../plugin-workspace/pluginWorkspaceStore", () => ({
  usePluginWorkspaceStore: { getState: () => ({ open: storeOpen }) },
}));
// 文案原样返回 key（带插件名时拼在后面），断言不依赖语言包内容。
vi.mock("../../i18n", () => ({
  getLocale: () => "zh-CN",
  tWorkspace: (key: string, options?: Record<string, unknown>) =>
    options?.plugin === undefined ? key : `${key}|${String(options.plugin)}`,
}));

import { openPluginEntry, resolveLaunchWindow } from "./pluginEntryLaunch";

const PLUGIN_ID = "p.float";
const PLUGIN_DISPLAY_NAME = "浮动时钟";
const NOTICE_ID = `${PLUGIN_ENTRY_NOTICE_ID_PREFIX}${PLUGIN_ID}`;

function definition(launchWindowId: string | null): AvailablePluginWorkspace {
  return {
    pluginId: PLUGIN_ID,
    pluginName: "float",
    pluginDisplayName: PLUGIN_DISPLAY_NAME,
    i18n: null,
    workspace: { id: "float_ui" },
    launchWindowId,
  } as AvailablePluginWorkspace;
}

function hostError(code: string): CommandError {
  return new CommandError({ code, message: "host rejected", retryable: false });
}

function reminders() {
  return useSystemReminderStore.getState().reminders;
}

describe("openPluginEntry", () => {
  beforeEach(() => {
    openPluginWindow.mockReset();
    storeOpen.mockClear();
    useSystemReminderStore.getState().reset();
    useAbilityFocusRequestStore.getState().clearRequest();
  });

  it("launch=window：以用户手势开窗，不开面板、不切页", async () => {
    openPluginWindow.mockResolvedValue({ window_handle: "h" });
    const beforePanel = vi.fn();
    await expect(
      openPluginEntry({ definition: definition("float_clock"), threadKey: "t1", beforePanel }),
    ).resolves.toBe("window");
    expect(openPluginWindow).toHaveBeenCalledWith({
      plugin_id: "p.float",
      window_id: "float_clock",
      user_activated: true,
    });
    expect(storeOpen).not.toHaveBeenCalled();
    expect(beforePanel).not.toHaveBeenCalled();
    expect(reminders()).toEqual([]);
  });

  it("开窗失败不回退到面板", async () => {
    openPluginWindow.mockRejectedValue(new Error("denied"));
    const beforePanel = vi.fn();
    await expect(
      openPluginEntry({ definition: definition("float_clock"), beforePanel }),
    ).resolves.toBe("window_failed");
    expect(storeOpen).not.toHaveBeenCalled();
    expect(beforePanel).not.toHaveBeenCalled();
  });

  it("窗口权限被拒：弹权限提示，点提示到能力页定位该插件，返回 window_failed", async () => {
    openPluginWindow.mockRejectedValue(
      hostError(PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_PERMISSION_DENIED),
    );
    await expect(openPluginEntry({ definition: definition("float_clock") })).resolves.toBe(
      "window_failed",
    );
    expect(storeOpen).not.toHaveBeenCalled();
    expect(reminders()).toHaveLength(1);
    const [notice] = reminders();
    expect(notice).toMatchObject({
      id: NOTICE_ID,
      tone: "warning",
      title: `${PLUGIN_ENTRY_NOTICE_I18N_KEY.TITLE}|${PLUGIN_DISPLAY_NAME}`,
      message: PLUGIN_ENTRY_NOTICE_I18N_KEY.PERMISSION_DENIED,
    });
    expect(notice.action).toBeTypeOf("function");

    await useSystemReminderStore.getState().activate(NOTICE_ID);
    expect(useAbilityFocusRequestStore.getState().request).toEqual({
      kind: "plugin",
      id: PLUGIN_ID,
    });
    expect(reminders()).toEqual([]);
  });

  it("其它宿主错误：弹稍后重试提示，不带动作", async () => {
    openPluginWindow.mockRejectedValue(hostError(PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_OPEN_FAILED));
    await expect(openPluginEntry({ definition: definition("float_clock") })).resolves.toBe(
      "window_failed",
    );
    expect(reminders()).toHaveLength(1);
    const [notice] = reminders();
    expect(notice).toMatchObject({
      id: NOTICE_ID,
      title: `${PLUGIN_ENTRY_NOTICE_I18N_KEY.TITLE}|${PLUGIN_DISPLAY_NAME}`,
      message: PLUGIN_ENTRY_NOTICE_I18N_KEY.RETRY_LATER,
    });
    expect(notice.action).toBeUndefined();
  });

  it("非宿主结构化错误也按稍后重试提示，不靠报错文字判断权限", async () => {
    openPluginWindow.mockRejectedValue(
      new Error(PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_PERMISSION_DENIED),
    );
    await expect(openPluginEntry({ definition: definition("float_clock") })).resolves.toBe(
      "window_failed",
    );
    expect(reminders()[0]?.message).toBe(PLUGIN_ENTRY_NOTICE_I18N_KEY.RETRY_LATER);
  });

  it("调用方自己显示失败时，一般失败不弹全局提示，仍返回 window_failed", async () => {
    openPluginWindow.mockRejectedValue(hostError(PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_OPEN_FAILED));
    await expect(
      openPluginEntry({ definition: definition("float_clock"), callerShowsFailure: true }),
    ).resolves.toBe("window_failed");
    expect(storeOpen).not.toHaveBeenCalled();
    expect(reminders()).toEqual([]);
  });

  it("调用方自己显示失败时，窗口权限被拒仍弹权限提示", async () => {
    openPluginWindow.mockRejectedValue(
      hostError(PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_PERMISSION_DENIED),
    );
    await expect(
      openPluginEntry({ definition: definition("float_clock"), callerShowsFailure: true }),
    ).resolves.toBe("window_failed");
    expect(reminders()).toHaveLength(1);
    expect(reminders()[0]).toMatchObject({
      id: NOTICE_ID,
      message: PLUGIN_ENTRY_NOTICE_I18N_KEY.PERMISSION_DENIED,
    });
  });

  it("同一插件连续失败只留一条提示，内容以最后一次为准", async () => {
    openPluginWindow.mockRejectedValueOnce(
      hostError(PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_OPEN_FAILED),
    );
    openPluginWindow.mockRejectedValueOnce(
      hostError(PLUGIN_WORKSPACE_ERROR.PLUGIN_WINDOW_PERMISSION_DENIED),
    );
    await openPluginEntry({ definition: definition("float_clock") });
    await openPluginEntry({ definition: definition("float_clock") });
    expect(reminders()).toHaveLength(1);
    expect(reminders()[0]?.message).toBe(PLUGIN_ENTRY_NOTICE_I18N_KEY.PERMISSION_DENIED);
  });

  it("默认（workspace）：先 beforePanel 再走 store.open", async () => {
    const order: string[] = [];
    const beforePanel = vi.fn(() => order.push("before"));
    storeOpen.mockImplementationOnce(async () => {
      order.push("open");
      return "leaf";
    });
    const def = definition(null);
    await expect(
      openPluginEntry({
        definition: def,
        placement: "replace_editor",
        threadKey: "t1",
        beforePanel,
      }),
    ).resolves.toBe("panel");
    expect(storeOpen).toHaveBeenCalledWith(def, "replace_editor", "t1");
    expect(order).toEqual(["before", "open"]);
    expect(openPluginWindow).not.toHaveBeenCalled();
    expect(reminders()).toEqual([]);
  });

  it("resolveLaunchWindow 只在锚点 workspace 吻合时返回窗口", () => {
    expect(resolveLaunchWindow(definition("float_clock"), "float_ui")).toBe("float_clock");
    expect(resolveLaunchWindow(definition("float_clock"), "other")).toBeNull();
    expect(resolveLaunchWindow(null, "float_ui")).toBeNull();
  });
});
