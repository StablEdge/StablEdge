/**
 * 模型配置页 v3 的核心接口（都经宿主 `me_core_config_request` 代调，白名单见 `me_core/config_proxy.rs`）。
 *
 * 核心还没有这些接口（老核心回 404）时，{@link listPresets} 返回 null，界面退回旧的按类型填表。
 */
import { ME_CONFIG_ROUTE, MeConfigError, createModel, meConfigRequest } from "../meCoreApi";
import type { MeListBody, MeProvider } from "../meCoreTypes";
import { suggestModelId } from "../meSchemaFields";
import type {
  MeBulkModelInput,
  MeBulkModelResult,
  MeDiscoveryRequest,
  MeDiscoveryResult,
  MeLocalService,
  MePreset,
} from "./mePresetTypes";

export const ME_PRESET_ROUTE = {
  PRESETS: "/v1/config/provider-presets",
  DISCOVERY: "/v1/config/model-discovery",
  LOCAL_SERVICES: "/v1/config/local-services",
} as const;

const HTTP_NOT_FOUND = 404;
/** LLM 模型配置里的上游模型名字段（与核心 model_schema 一致）。 */
export const ME_UPSTREAM_MODEL_FIELD = "provider_model_name";

export interface MePresetApi {
  listPresets(): Promise<MePreset[] | null>;
  discoverModels(request: MeDiscoveryRequest): Promise<MeDiscoveryResult>;
  listLocalServices(): Promise<MeLocalService[]>;
  bulkCreateModels(providerId: string, models: MeBulkModelInput[]): Promise<string[]>;
}

const isNotFound = (error: unknown) =>
  error instanceof MeConfigError && error.status === HTTP_NOT_FOUND;

/** 老核心没有 `models:bulk` 时逐个建（不是一次写入，中途失败前面的保留）。 */
async function createModelsOneByOne(providerId: string, models: MeBulkModelInput[]) {
  const created: string[] = [];
  for (const model of models) {
    const id = model.id ?? suggestModelId(model.provider_model_name);
    await createModel({
      model_id: id,
      provider_id: providerId,
      config: { [ME_UPSTREAM_MODEL_FIELD]: model.provider_model_name },
    });
    created.push(id);
  }
  return created;
}

const hostPresetApi: MePresetApi = {
  async listPresets() {
    try {
      const body = await meConfigRequest<MeListBody<MePreset>>("GET", ME_PRESET_ROUTE.PRESETS);
      return body?.items ?? [];
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  },
  discoverModels: (request) =>
    meConfigRequest<MeDiscoveryResult>("POST", ME_PRESET_ROUTE.DISCOVERY, { body: request }),
  async listLocalServices() {
    try {
      const body = await meConfigRequest<MeListBody<MeLocalService>>(
        "GET",
        ME_PRESET_ROUTE.LOCAL_SERVICES,
      );
      return body?.items ?? [];
    } catch (error) {
      // 本机检测在 MH 第二批，没有就不标「本机运行中」。
      if (isNotFound(error)) return [];
      throw error;
    }
  },
  async bulkCreateModels(providerId, models) {
    if (!models.length) return [];
    const path = `${ME_CONFIG_ROUTE.PROVIDERS}/${encodeURIComponent(providerId)}`;
    const current = await meConfigRequest<MeProvider>("GET", path);
    try {
      const result = await meConfigRequest<MeBulkModelResult>("POST", `${path}/models:bulk`, {
        body: { expected_revision: current.revision, models },
      });
      return result.created.map((item) => item.id);
    } catch (error) {
      if (isNotFound(error)) return createModelsOneByOne(providerId, models);
      throw error;
    }
  },
};

let override: MePresetApi | null = null;

/** 测试注入；传 null 还原。 */
export function setMePresetApiForTest(api: MePresetApi | null) {
  override = api;
}

export function mePresetApi(): MePresetApi {
  return override ?? hostPresetApi;
}
