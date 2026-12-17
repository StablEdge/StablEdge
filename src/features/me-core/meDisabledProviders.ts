/**
 * 已停用、但下面还有模型的服务商（P-006）。停用后这些模型从模型目录里消失，目录为空时如果只说
 * 「还没有可用的模型，去添加」，用户会以为配置丢了；这里给出名字，提示条改说「DeepSeek 已停用，去启用」。
 *
 * 只在 Me 的模型目录为空时读一次服务商列表（输入框提示条挂出时），模型页改完配置后也刷新一次。
 *
 * 同一次读取顺带记下每家服务商按界面语言的显示名（`labels`，P-031）：选模型下拉第一列和服务商页取同一个名字，
 * 不再直接用目录里存着的 provider name（英文界面下会写「智谱 GLM」）。目录不为空时也要名字，
 * 所以选模型下拉挂出时（Me）另读一次。
 */
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { getLocale } from "../../i18n";
import { logger } from "../../platform/log";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { listProviders, listProviderTypes } from "./meCoreApi";
import type { MeProvider, MeProviderType } from "./meCoreTypes";
import { providerDisplayName } from "./meProviderName";
import { mePresetApi } from "./model-config/mePresetApi";
import type { MePreset } from "./model-config/mePresetTypes";

interface MeDisabledProvidersState {
  /** 已停用且有模型的服务商显示名。 */
  names: string[];
  /** provider id → 按界面语言的显示名（全部服务商）。 */
  labels: Record<string, string>;
  refresh: () => Promise<void>;
}

function nameOf(
  provider: MeProvider,
  presets: readonly MePreset[],
  language: string,
  types: readonly MeProviderType[],
): string {
  return providerDisplayName(
    provider,
    presets.find((item) => item.id === provider.preset),
    language,
    types.find((item) => item.type === provider.type)?.label,
  );
}

/** 名字按界面语言取（P-026）；不给预设时用存着的名字，自定义类型没起名的用类型名。 */
export function disabledProviderNames(
  providers: MeProvider[],
  presets: readonly MePreset[] = [],
  language = "",
  types: readonly MeProviderType[] = [],
): string[] {
  return providers
    .filter((provider) => !provider.enabled && provider.model_count > 0)
    .map((provider) => nameOf(provider, presets, language, types));
}

/** 全部服务商的显示名，同一套取名规则；用户自己起的名字原样保留。 */
export function providerLabels(
  providers: MeProvider[],
  presets: readonly MePreset[] = [],
  language = "",
  types: readonly MeProviderType[] = [],
): Record<string, string> {
  return Object.fromEntries(
    providers.map((provider) => [provider.id, nameOf(provider, presets, language, types)]),
  );
}

export const useMeDisabledProvidersStore = create<MeDisabledProvidersState>((set) => ({
  names: [],
  labels: {},
  refresh: async () => {
    try {
      const [providers, presets, types] = await Promise.all([
        listProviders(),
        mePresetApi()
          .listPresets()
          .catch(() => null),
        listProviderTypes().catch(() => null),
      ]);
      const language = getLocale();
      set({
        names: disabledProviderNames(providers, presets ?? [], language, types ?? []),
        labels: providerLabels(providers, presets ?? [], language, types ?? []),
      });
    } catch (error) {
      // 读不到就退回「还没有可用的模型」，不挡发送提示。
      logger.warn("[me-core] list providers for disabled hint failed", { error });
      set({ names: [], labels: {} });
    }
  },
}));

/** `active` 为真（Me 且目录为空）时刷新一次；切界面语言后重取，名字跟着换。 */
export function useRefreshMeDisabledProviders(active: boolean) {
  const { i18n } = useTranslation();
  // 只 mock 了 t 的测试里没有 i18n；拿不到语言就不刷新。
  const language = i18n?.language;
  useEffect(() => {
    if (active && language) void useMeDisabledProvidersStore.getState().refresh();
  }, [active, language]);
}

/**
 * 已停用服务商：`names` 是按界面语言连起来的名字（Intl.ListFormat，英文「A and B」），`count` 给
 * `meCore.status.providerDisabled` 选单复数（英文「is / are」）。
 */
export interface MeDisabledProviders {
  names: string;
  count: number;
}

export function joinProviderNames(names: readonly string[], language: string): string {
  try {
    return new Intl.ListFormat(language, { type: "conjunction" }).format(names);
  } catch {
    return names.join(", ");
  }
}

/**
 * provider id → 显示名；还没读到时为空，选模型下拉退回目录里的名字。
 * Me 下挂出时和切语言时读一次；团队版不读（目录没有 source，用不到）。
 */
export function useMeProviderLabels(): Readonly<Record<string, string>> {
  useRefreshMeDisabledProviders(BUILD_CAPS.LOCAL_MODEL_CORE);
  return useMeDisabledProvidersStore((s) => s.labels);
}

/** 没有已停用的服务商时为 null。 */
export function useMeDisabledProviderLabel(): MeDisabledProviders | null {
  const names = useMeDisabledProvidersStore((s) => s.names);
  const { i18n } = useTranslation();
  if (names.length === 0) return null;
  return { names: joinProviderNames(names, i18n.language), count: names.length };
}
