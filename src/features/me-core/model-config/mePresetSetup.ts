/**
 * 按预设添加服务商（模型配置页 v3）的写入顺序，和 `meProviderSetup.ts` 的旧表单同一套规矩：
 *
 * 1. 草稿 Key：抽屉里要拉列表时，先经宿主 `me_core_key_set` 把明文写进钥匙串并推给核心，
 *    引用 `keychain:<要建的供应商 id>/1`；保存时沿用同一个引用，取消时删掉。界面不碰 Key 明文以外的机密；
 * 2. `POST /v1/config/providers`：带 `preset`、`connection`，`config` 只放用户改过的地址，其余由核心按接入方式补；
 * 3. 再写一次 Key：供应商建好以后宿主才能按它的生效地址登记信任（D10）；
 * 4. `POST /v1/config/providers/{id}/models:bulk`：勾选的和手填的模型一次写入；
 * 5. `POST /v1/config/providers/{id}/test`。
 *
 * 哪一步失败就停在哪一步，抛 {@link MeSetupError}；供应商建好之后的失败由列表里那一行接着处理，不回滚。
 */
import { logger } from "../../../platform/log";
import { createProvider, meKeyDelete, meKeySet, testProvider, trustOrigins } from "../meCoreApi";
import type { MeTestResult } from "../meCoreTypes";
import { ME_FIRST_KEY_SLOT, MeSetupError, meKeyRef } from "../meProviderSetup";
import { isChatModel } from "./meDiscoveryText";
import { mePresetApi } from "./mePresetApi";
import {
  ME_PRESET_GROUP,
  type MeBulkModelInput,
  type MeDiscoveredModel,
  type MeDiscoveryResult,
  type MeModelCapabilityConfig,
  type MePreset,
  type MePresetConnection,
} from "./mePresetTypes";

/** 核心用预设补过字段的模型（MH 1527bce：hint_source="preset"）。 */
const HINT_FROM_PRESET = "preset";

/** 默认勾哪些：本机服务的对话模型（用户自己装的）、预设里写过的模型；已添加的和非对话模型不勾。 */
export function defaultSelection(preset: MePreset, models: MeDiscoveredModel[]): string[] {
  const local = preset.group === ME_PRESET_GROUP.LOCAL;
  return models
    .filter(
      (item) =>
        isChatModel(item) &&
        !item.configured_as &&
        (local || item.hint_source === HINT_FROM_PRESET),
    )
    .map((item) => item.id);
}

/** 草稿 Key 写进钥匙串，返回它的引用。 */
export async function writeDraftKey(providerId: string, secret: string): Promise<string> {
  await meKeySet(providerId, ME_FIRST_KEY_SLOT, secret.trim());
  return meKeyRef(providerId, ME_FIRST_KEY_SLOT);
}

/** 取消添加：删掉草稿 Key。失败只记日志（下次同名供应商写 Key 时会覆盖）。 */
export async function dropDraftKey(providerId: string): Promise<void> {
  await meKeyDelete(providerId, ME_FIRST_KEY_SLOT).catch((error: unknown) =>
    logger.warn("[me-core] draft key cleanup failed", { providerId, error }),
  );
}

export interface MeDraftDiscovery {
  preset: MePreset;
  connection: MePresetConnection;
  baseUrl: string;
  keyRef: string | null;
}

/** 没保存的服务商拉列表；地址和预设一样时不传，交给核心按接入方式取。 */
export function discoverDraft(draft: MeDraftDiscovery): Promise<MeDiscoveryResult> {
  const baseUrl = draft.baseUrl.trim();
  return mePresetApi().discoverModels({
    preset_id: draft.preset.id,
    connection_id: draft.connection.id,
    ...(baseUrl && baseUrl !== draft.connection.base_url ? { base_url: baseUrl } : {}),
    ...(draft.keyRef ? { key_ref: draft.keyRef } : {}),
  });
}

/** 用户确认「Key 会发往 {origin}」：地址取自核心返回，界面不推断。 */
export const trustDraftOrigin = (keyRef: string, origin: string) => trustOrigins(keyRef, [origin]);

/** 新核心（P-005 起）的拉列表结果一定带这个键（值可以是 null）。 */
const ME_DISCOVERY_RICH_FIELD = "default_thinking";

const flag = (value: unknown): boolean | undefined =>
  typeof value === "boolean" ? value : undefined;
const count = (value: unknown): number | undefined =>
  typeof value === "number" && value > 0 ? value : undefined;

/**
 * 拉到的结果里已知的能力字段（核心已按 用户 > 上游 > 能力表 > 预设 合成）：只取非 null 的，
 * 不知道的字段不写，交给核心默认。老核心的结果没有这些字段，得到的就只有旧的三项。
 */
export function capabilityConfigOf(model: MeDiscoveredModel): MeModelCapabilityConfig {
  const caps = model.capabilities ?? {};
  const entries: [keyof MeModelCapabilityConfig, unknown][] = [
    ["context_window", count(model.context_window)],
    ["is_multimodal", flag(caps.vision)],
    ["has_thinking", flag(caps.thinking)],
  ];
  // 老核心的写入接口拒收多出来的字段：结果里没有 P-005 字段时只写上面三项。
  if (ME_DISCOVERY_RICH_FIELD in model) {
    entries.push(
      ["max_output_tokens", count(model.max_output_tokens)],
      [
        "input_modalities",
        Array.isArray(model.input_modalities) ? model.input_modalities : undefined,
      ],
      ["supports_tools", flag(caps.tools)],
      ["supports_thinking_disabled", flag(model.supports_thinking_disabled)],
      ["thinking_forced", flag(model.thinking_forced)],
      ["default_thinking", flag(model.default_thinking)],
      [
        "thinking_efforts",
        Array.isArray(model.thinking_efforts) ? model.thinking_efforts : undefined,
      ],
    );
  }
  return Object.fromEntries(
    entries.filter(([, value]) => value !== undefined),
  ) as MeModelCapabilityConfig;
}

/** 拉到的模型 → 一次写入的条目（能力由拉到的结果带出）。 */
export function bulkInputOf(model: MeDiscoveredModel): MeBulkModelInput {
  return { provider_model_name: model.id, ...capabilityConfigOf(model) };
}

export interface MePresetSaveInput {
  preset: MePreset;
  connection: MePresetConnection;
  providerId: string;
  baseUrl: string;
  secret: string;
  models: MeBulkModelInput[];
}

async function step<T>(name: MeSetupError["step"], run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new MeSetupError(name, error);
  }
}

/** 返回连接测试结果；没加模型时不测（核心没有模型可挑），返回 null。 */
export async function savePresetProvider(input: MePresetSaveInput): Promise<MeTestResult | null> {
  const secret = input.secret.trim();
  const baseUrl = input.baseUrl.trim();
  const keyRef = secret ? meKeyRef(input.providerId, ME_FIRST_KEY_SLOT) : null;
  await step("provider", () =>
    createProvider({
      id: input.providerId,
      type: input.connection.type,
      // 不传 name（P-026）：显示名按界面语言从预设取；传空串 MH 会 422。
      preset: input.preset.id,
      connection: input.connection.id,
      config: baseUrl && baseUrl !== input.connection.base_url ? { base_url: baseUrl } : {},
      ...(keyRef ? { initial_key: { key_ref: keyRef } } : {}),
    }),
  );
  if (secret) await step("key", () => meKeySet(input.providerId, ME_FIRST_KEY_SLOT, secret));
  if (!input.models.length) return null;
  await step("model", () => mePresetApi().bulkCreateModels(input.providerId, input.models));
  return step("test", () => testProvider(input.providerId));
}
