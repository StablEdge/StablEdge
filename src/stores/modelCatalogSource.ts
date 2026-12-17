/**
 * 模型目录从哪里来（第二段对齐稿 v0.2 §2.1）：
 * - 团队版：DAB `/api/v1/desktop/models`；
 * - StablEdge Me（`BUILD_CAPS.LOCAL_MODEL_CORE`）：sidecar `/api/v1/settings/model-keys` 的 `models`。
 *   sidecar 用调用令牌读本地核心 `/v1/llm/public-models`，已翻成与 DAB 相同的目录项形状
 *   （`python/app/llm/core/catalog.py`），所以两个形态共用 `parseModelCatalog`。
 */
import { apiClient } from "../api/client";
import { BUILD_CAPS } from "../platform/buildFlavor";
import { sidecarFetch } from "../platform/sidecar";
import type { CatalogModelWire, ModelCatalogResponse } from "./modelCatalogParse";

export const DAB_MODEL_CATALOG_PATH = "/api/v1/desktop/models";
export const SIDECAR_MODEL_CATALOG_PATH = "/api/v1/settings/model-keys";

interface SidecarModelKeys {
  keys?: string[];
  models?: CatalogModelWire[];
}

export async function fetchModelCatalog(): Promise<ModelCatalogResponse> {
  if (!BUILD_CAPS.LOCAL_MODEL_CORE) {
    return apiClient.getAgent<ModelCatalogResponse>(DAB_MODEL_CATALOG_PATH);
  }
  const data = await sidecarFetch<SidecarModelKeys>(SIDECAR_MODEL_CATALOG_PATH);
  return { models: Array.isArray(data?.models) ? data.models : [] };
}
