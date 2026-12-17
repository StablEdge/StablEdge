import type { TFunction } from "i18next";
import type { ThinkingEffort } from "../../stores/modelCatalog";

/**
 * 思考档的展示名。model-hub 下发的 `display_name` 是中文（高、默认思考…），
 * 英文界面会露出中文（U-17）；已知档位 id 走语言包，未知档位回退服务端名称。
 * 注意：mobile-companion 用 `display_name` 与手机端匹配，那里不要改用本函数。
 */
const EFFORT_LABEL_KEYS: ReadonlyMap<string, string> = new Map([
  ["low", "model.effort.low"],
  ["medium", "model.effort.medium"],
  ["high", "model.effort.high"],
  ["max", "model.effort.max"],
  ["xhigh", "model.effort.xhigh"],
  ["default", "model.effort.default"],
]);

const EFFORT_LABEL_NAMESPACE = "chat";

export function effortDisplayName(
  effort: Pick<ThinkingEffort, "id" | "display_name">,
  t: TFunction,
): string {
  const key = EFFORT_LABEL_KEYS.get(effort.id);
  return key
    ? t(key, { ns: EFFORT_LABEL_NAMESPACE, defaultValue: effort.display_name })
    : effort.display_name;
}
