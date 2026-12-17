/**
 * 「刷新模型列表」、添加模型以后把拉到的能力字段和服务商价补回已保存的模型（P-005 / Q-422）：
 * 老版本只存了三项能力，思考开关、档位这些要靠刷新一次补齐；服务商价的规矩见 `meUpstreamPrice`。
 *
 * 规矩：只写拉到结果里非 null 的字段；用户手改过的字段（`user_overrides` 里列的）不动；
 * 值和已存的一样就不写；一个模型一次 PATCH（能力和价格合在一起），逐个来（revision 是整份配置的，每次现取）。
 */
import { logger } from "../../../platform/log";
import { patchModel } from "../meCoreApi";
import type { MeModel } from "../meCoreTypes";
import { capabilityConfigOf } from "./mePresetSetup";
import type { MeDiscoveredModel } from "./mePresetTypes";
import { upstreamPricePatchOf } from "./meUpstreamPrice";

const USER_OVERRIDES_FIELD = "user_overrides";

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function overriddenOf(model: MeModel): Set<string> {
  const names = model.config?.[USER_OVERRIDES_FIELD];
  return new Set(
    Array.isArray(names) ? names.filter((n): n is string => typeof n === "string") : [],
  );
}

/** 某个已存模型需要补的字段；没有要补的返回 null。 */
export function capabilityPatchOf(
  discovered: MeDiscoveredModel,
  saved: MeModel,
): Record<string, unknown> | null {
  const overridden = overriddenOf(saved);
  const current = saved.config ?? {};
  const patch = Object.fromEntries(
    Object.entries(capabilityConfigOf(discovered)).filter(
      ([name, value]) => !overridden.has(name) && !sameValue(current[name], value),
    ),
  );
  return Object.keys(patch).length ? patch : null;
}

/** 能力补丁和价格补丁合成一个 PATCH 体；都不用写返回 null。 */
export function savedModelPatchOf(
  discovered: MeDiscoveredModel,
  saved: MeModel,
): Record<string, unknown> | null {
  const capabilities = capabilityPatchOf(discovered, saved);
  const price = upstreamPricePatchOf(discovered, saved);
  if (!capabilities && !price) return null;
  const config = { ...(capabilities ?? {}), ...((price?.config as object | undefined) ?? {}) };
  return { ...(price ?? {}), ...(Object.keys(config).length ? { config } : {}) };
}

const UPSTREAM_NAME_FIELD = "provider_model_name";

/** 拉到的条目对应哪个已存模型：先看核心标的 `configured_as`，刚加的（结果里还没标）按上游名对。 */
function savedOf(item: MeDiscoveredModel, saved: MeModel[]): MeModel | undefined {
  if (item.configured_as) return saved.find((model) => model.model_id === item.configured_as);
  return saved.find((model) => model.config?.[UPSTREAM_NAME_FIELD] === item.id);
}

/** 返回补过的模型 id；单个失败只记日志，不挡其他模型和列表展示。 */
export async function syncSavedModels(
  discovered: MeDiscoveredModel[],
  saved: MeModel[],
): Promise<string[]> {
  const patched: string[] = [];
  for (const item of discovered) {
    const model = savedOf(item, saved);
    const patch = model ? savedModelPatchOf(item, model) : null;
    if (!model || !patch) continue;
    try {
      await patchModel(model.model_id, patch);
      patched.push(model.model_id);
    } catch (error) {
      logger.warn("[me-core] model sync failed", { modelId: model.model_id, error });
    }
  }
  return patched;
}
