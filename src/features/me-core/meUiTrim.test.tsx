/**
 * StablEdge Me 的界面裁剪（用户 12-08 实测反馈）：没有模型时的提示、空模型选择器、错误条文案、
 * 侧栏「Agent 团队」。能力位是模块求值时的常量，所以每个用例重置模块后动态导入；团队版各留一条对照。
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const emitUiEventMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
vi.mock("../../platform/emit", () => ({ emitUiEvent: emitUiEventMock }));
const invokeCmdMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => null));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  invokeCmd: invokeCmdMock,
}));

/** 重置模块后动态导入语言包和组件很慢，渲染用例放宽超时。 */
const RENDER_TIMEOUT_MS = 30_000;

afterEach(() => {
  cleanup();
});

/** 把键和命名空间原样拼出来，断言走的是哪条文案。 */
const keyT = ((key: string, options?: { ns?: string }) =>
  `${options?.ns ?? "chat"}:${key}`) as never;

async function renderEmpty() {
  const { initI18n } = await import("../../i18n");
  await initI18n("zh-CN");
  const { ModelCascaderEmpty } = await import("../../components/Chat/ModelCascaderToolbar");
  const setOpen = vi.fn();
  const onRefresh = vi.fn();
  render(<ModelCascaderEmpty onRefresh={onRefresh} refreshing={false} setOpen={setOpen} />);
  return { setOpen, onRefresh };
}

describe("StablEdge Me 的界面裁剪", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("VITE_STABLEDGE_FLAVOR", "me");
    emitUiEventMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("没有模型时发送提示是「去添加模型」，不提企业管理员", async () => {
    const { sendDisabledReasonText } = await import("../chat/composerBlockReason");
    expect(sendDisabledReasonText(keyT, "model_unavailable", "empty")).toBe(
      "settings:meCore.status.noModels",
    );
    expect(sendDisabledReasonText(keyT, "model_unavailable", "error")).toBe(
      "settings:meCore.providers.notReady",
    );
  });

  it(
    "空模型选择器给出「去添加」，点了关面板并打开模型设置页",
    async () => {
      const { EVENT } = await import("../../platform/events");
      const { setOpen } = await renderEmpty();
      expect(screen.getByTestId("model-cascader-empty").textContent).toContain("还没有可用的模型");
      fireEvent.click(screen.getByTestId("model-cascader-add"));
      expect(setOpen).toHaveBeenCalledWith(false);
      expect(emitUiEventMock).toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, { tab: "agent.model" });
    },
    RENDER_TIMEOUT_MS,
  );

  it("服务商被停用导致没有模型时，提示「X 已停用」而不是「去添加」（P-006）", async () => {
    const { sendDisabledReasonText } = await import("../chat/composerBlockReason");
    const disabled = { names: "DeepSeek", count: 1 };
    expect(sendDisabledReasonText(keyT, "model_unavailable", "empty", disabled)).toBe(
      "settings:meCore.status.providerDisabled",
    );
    const { disabledProviderNames } = await import("./meDisabledProviders");
    expect(
      disabledProviderNames([
        { id: "deepseek", name: "DeepSeek", enabled: false, model_count: 2 },
        { id: "empty", name: "", enabled: false, model_count: 0 },
        { id: "on", name: "On", enabled: true, model_count: 3 },
      ] as never),
    ).toEqual(["DeepSeek"]);
  });

  it("选模型下拉的服务商名和服务商页同一来源：预设名跟界面语言，自己起的名字原样（P-031）", async () => {
    const { providerLabels } = await import("./meDisabledProviders");
    const presets = [
      { id: "zhipu", label: "Z.ai", display_names: { "zh-CN": "智谱 GLM", "en-US": "Z.ai" } },
    ];
    expect(
      providerLabels(
        [
          { id: "zhipu", name: "智谱 GLM", preset: "zhipu" },
          { id: "mine", name: "公司网关", preset: "zhipu" },
        ] as never,
        presets as never,
        "en-US",
      ),
    ).toEqual({ zhipu: "Z.ai", mine: "公司网关" });
  });

  it(
    "空模型选择器在服务商停用时给出「去启用」",
    async () => {
      const { useMeDisabledProvidersStore } = await import("./meDisabledProviders");
      useMeDisabledProvidersStore.setState({ names: ["DeepSeek"], refresh: async () => {} });
      await renderEmpty();
      expect(screen.getByTestId("model-cascader-empty").textContent).toContain("DeepSeek 已停用");
      expect(screen.getByTestId("model-cascader-add").textContent).toBe("去启用");
    },
    RENDER_TIMEOUT_MS,
  );

  it("带图请求的 400 给换模型入口，普通 400 不误提示", async () => {
    const { parseDabSseError, decideDabError } = await import("../../entities/errors");
    const { errorNoticeText } = await import("./meErrorText");
    const decide = (code: string) => {
      const detail = parseDabSseError({ type: "error", code, status: 400, retryable: false });
      if (!detail) throw new Error("Missing error details");
      return decideDabError(detail);
    };
    const image = decide("IMAGE_REQUEST_REJECTED");
    expect(image).toMatchObject({ known: true, canRetry: false, pausesQueue: true });
    expect(image.actions).toContain("pick_model");
    expect(errorNoticeText(image).textKey).toBe("errors.codes.imageRequestRejected");
    expect(errorNoticeText(decide("PROVIDER_BAD_REQUEST")).textKey).toBe("errors.me.unknown");
  });

  it("供应商相关错误换成 Me 文案并给模型设置入口，认不出的码不提管理员", async () => {
    const { errorNoticeText } = await import("./meErrorText");
    expect(
      errorNoticeText({
        code: "PROVIDER_AUTH_FAILED",
        known: true,
        textKey: "errors.codes.providerAuthFailed",
      }),
    ).toEqual({ textKey: "errors.me.providerAuthFailed", openModelSettings: true });
    expect(errorNoticeText({ code: "MODEL_NOT_ASSIGNED", known: true, textKey: "x" })).toEqual({
      textKey: "meCore.status.noModels",
      ns: "settings",
      openModelSettings: true,
    });
    expect(errorNoticeText({ code: "SOMETHING_NEW", known: false, textKey: "x" })).toEqual({
      textKey: "errors.me.unknown",
      openModelSettings: false,
    });
  });

  it("宿主凭据码（团队账号会话）一律说需要团队版账号，不出未登记错误", async () => {
    const { errorNoticeText } = await import("./meErrorText");
    for (const code of [
      "CREDENTIAL_NOT_AUTHENTICATED",
      "CREDENTIAL_SESSION_INVALID",
      "CREDENTIAL_CONTEXT_CHANGED",
      "CREDENTIAL_PASSWORD_CHANGE_REQUIRED",
      "CREDENTIAL_TEMPORARILY_UNAVAILABLE",
    ]) {
      expect(errorNoticeText({ code, known: false, textKey: "errors.codes.unknown" })).toEqual({
        textKey: "errors.me.accountRequired",
        openModelSettings: false,
      });
    }
  });

  it("出口拒绝码：认不出也给 Me 文案，只能换模型的不给设置入口", async () => {
    const { errorNoticeText } = await import("./meErrorText");
    const unknown = { known: false, textKey: "errors.codes.unknown" };
    expect(
      errorNoticeText({
        code: "ORIGIN_NOT_TRUSTED",
        known: true,
        textKey: "errors.codes.originNotTrusted",
      }),
    ).toEqual({ textKey: "errors.codes.originNotTrusted", openModelSettings: true });
    expect(errorNoticeText({ code: "UPSTREAM_AUTH_SELF_SIGNED", ...unknown })).toEqual({
      textKey: "errors.me.upstreamAuthSelfSigned",
      openModelSettings: false,
    });
    expect(errorNoticeText({ code: "UPSTREAM_AUTH_PLACEMENT_UNSUPPORTED", ...unknown })).toEqual({
      textKey: "errors.me.upstreamAuthPlacementUnsupported",
      openModelSettings: false,
    });
    // 取不到 Key、地址范围不对：改服务商设置能修，给设置入口。
    for (const [code, textKey] of [
      ["UPSTREAM_AUTH_UNAVAILABLE", "errors.me.upstreamAuthUnavailable"],
      ["UPSTREAM_PRIVATE_ADDRESS", "errors.me.upstreamPrivateAddress"],
      ["UPSTREAM_PUBLIC_ADDRESS", "errors.me.upstreamPublicAddress"],
      ["UPSTREAM_BLOCKED_ADDRESS", "errors.me.upstreamBlockedAddress"],
    ]) {
      expect(errorNoticeText({ code, ...unknown })).toEqual({ textKey, openModelSettings: true });
    }
  });

  it("消息中心不调 Me 里没注册的同步命令", async () => {
    invokeCmdMock.mockClear();
    const { useNotificationStore } = await import("../notifications/notificationStore");
    await useNotificationStore.getState().refresh();
    await expect(useNotificationStore.getState().markRead(["n1"])).resolves.toBe(true);
    expect(invokeCmdMock).not.toHaveBeenCalled();
  });

  it("侧栏不显示「Agent 团队」", async () => {
    const { VISIBLE_NAV_ITEMS } = await import("../../components/Layout/sidebarNavItems");
    expect(VISIBLE_NAV_ITEMS.some((item) => item.id === "team")).toBe(false);
  });
});

describe("团队版对照（不注入形态）", () => {
  beforeEach(() => {
    vi.resetModules();
    emitUiEventMock.mockClear();
  });

  it("文案与入口保持原样", async () => {
    const { sendDisabledReasonText } = await import("../chat/composerBlockReason");
    const { errorNoticeText } = await import("./meErrorText");
    const { VISIBLE_NAV_ITEMS } = await import("../../components/Layout/sidebarNavItems");
    expect(sendDisabledReasonText(keyT, "model_unavailable", "empty")).toBe(
      "chat:errors.codes.modelNotAssigned",
    );
    expect(
      errorNoticeText({ code: "PROVIDER_AUTH_FAILED", known: true, textKey: "errors.codes.a" }),
    ).toEqual({ textKey: "errors.codes.a", openModelSettings: false });
    expect(VISIBLE_NAV_ITEMS.find((item) => item.id === "team")?.labelKey).toBe("nav.team");
  });

  it(
    "空模型选择器没有「去添加」，只有刷新",
    async () => {
      await renderEmpty();
      expect(screen.queryByTestId("model-cascader-add")).toBeNull();
      expect(screen.getByTestId("model-cascader-empty")).toBeTruthy();
    },
    RENDER_TIMEOUT_MS,
  );
});
