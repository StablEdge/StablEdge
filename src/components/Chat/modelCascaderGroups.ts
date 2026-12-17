import type { ModelBrand } from "../../stores/modelCatalog";
import type { ChatModel } from "../../stores/modelStore";
import { ACCESS_SCOPE_DEDICATED, companyForModel } from "./modelSelectorBranding";

/** 级联第一列的一组：`name` 是唯一键（预览、展开都按它认组），`label` 才是显示的文字。 */
export interface CascaderGroup {
  name: string;
  label: string;
  /**
   * 名字下面的主机名：只在两组以上服务商显示名相同（同一家配了两个地址）时才有，用来区分（P-015 / P-031）；
   * 名字不重复、按品牌分组时都没有。
   */
  host?: string;
  models: ChatModel[];
  /** 组内第一个模型的目录品牌（P-013），图标只看它。 */
  brand?: ModelBrand;
  /** 按目录 `source` 分出来的服务商组：同一个模型在两家下面各出现一次，看得出走的是哪家。 */
  bySource: boolean;
}

export function isDedicatedModel(model: ChatModel | undefined): boolean {
  return model?.accessScope === ACCESS_SCOPE_DEDICATED;
}

/** provider id → 按界面语言的服务商显示名（和服务商页同一来源）；没有的退回目录里的 providerName。 */
export type ProviderLabels = Readonly<Record<string, string>>;

/** 目录带了 `source`（Me 版）时按「服务商 + 主机名」分；没有 source 的目录（团队版）按 capabilities.brand 分。 */
function sourceGroup(
  model: ChatModel | undefined,
  labels: ProviderLabels = {},
): { name: string; label: string; host?: string } | null {
  const source = model?.source;
  if (!source) return null;
  const localized = source.providerId ? labels[source.providerId] : undefined;
  const label = localized || source.providerName || source.providerId || source.host || "";
  if (!label) return null;
  return {
    name: `source:${source.providerId ?? label}|${source.host ?? ""}`,
    label,
    host: source.host,
  };
}

export function groupNameForModel(
  model: ChatModel | undefined,
  dedicatedGroupName: string,
): string {
  if (isDedicatedModel(model)) return dedicatedGroupName;
  return sourceGroup(model)?.name ?? companyForModel(model);
}

/** 专属模型独立归入「专属」分组并排最前；其余按出现顺序分组。 */
export function buildCascaderGroups(
  models: ChatModel[],
  dedicatedGroupName: string,
  providerLabels: ProviderLabels = {},
): CascaderGroup[] {
  const groups = new Map<string, CascaderGroup>();
  const dedicated = models.filter(isDedicatedModel);
  for (const m of models.filter((model) => !isDedicatedModel(model))) {
    const source = sourceGroup(m, providerLabels);
    const name = source?.name ?? companyForModel(m);
    const group = groups.get(name);
    if (group) {
      group.models.push(m);
      continue;
    }
    groups.set(name, {
      name,
      label: source?.label ?? name,
      host: source?.host,
      models: [m],
      brand: m.brand,
      bySource: source !== null,
    });
  }
  const shared = keepHostOnlyForSameLabels([...groups.values()]);
  if (dedicated.length === 0) return shared;
  const dedicatedGroup: CascaderGroup = {
    name: dedicatedGroupName,
    label: dedicatedGroupName,
    models: dedicated,
    brand: dedicated[0].brand,
    bySource: false,
  };
  return [dedicatedGroup, ...shared];
}

/** 显示名不重复的组去掉主机名；重复的（忽略大小写和首尾空白）保留，靠它区分。 */
function keepHostOnlyForSameLabels(groups: CascaderGroup[]): CascaderGroup[] {
  const count = new Map<string, number>();
  const keyOf = (group: CascaderGroup) => (group.label ?? "").trim().toLowerCase();
  for (const group of groups.filter((item) => item.host)) {
    count.set(keyOf(group), (count.get(keyOf(group)) ?? 0) + 1);
  }
  return groups.map((group) =>
    group.host && (count.get(keyOf(group)) ?? 0) < 2 ? { ...group, host: undefined } : group,
  );
}

/**
 * 把 API 名排成可读名：按 `-` 分段、首字母大写；只有两侧都是纯数字段时才当版本号连成「5.4」
 * （`glm-5-4` → Glm 5.4，`qwen4-35b-a3b` 不会变成 4.35）；`35b`、`a3b` 这类参数量段大写成 35B、A3B。
 * 带 `/` 的只取最后一段（路由前缀留给副标题）。
 */
export function readableModelName(apiName: string): string {
  const base = apiName.slice(apiName.lastIndexOf("/") + 1);
  const parts = base.split("-").filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    const prev = out[out.length - 1];
    if (prev !== undefined && /^\d+$/.test(part) && /(^|\s)\d+(\.\d+)*$/.test(prev)) {
      out[out.length - 1] = `${prev}.${part}`;
      continue;
    }
    if (/^a?\d+(\.\d+)?[bkm]$/i.test(part)) {
      out.push(part.toUpperCase());
      continue;
    }
    out.push(part.charAt(0).toUpperCase() + part.slice(1));
  }
  return out.join(" ");
}

const sameName = (a: string | undefined, b: string | undefined) =>
  Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());

/**
 * 行上显示的名字（P-015：友好名为主，API 原名作副标题）。只对带 `source` 的目录（Me 版）生效，
 * 团队版目录的 display_name 本来就是运营配好的名字，原样显示、不加副标题。
 * 目录里的 display_name 只是 API 名（添加时没取到友好名）时，按 API 名排一个可读的名字。
 */
export function modelRowNames(model: ChatModel): { title: string; apiName: string | null } {
  if (!model.source) return { title: model.displayName, apiName: null };
  const apiName = model.providerModelName || model.key;
  const hasFriendly =
    Boolean(model.displayName) &&
    !sameName(model.displayName, model.key) &&
    !sameName(model.displayName, model.providerModelName);
  const title = hasFriendly ? model.displayName : readableModelName(apiName);
  return { title, apiName: sameName(title, apiName) ? null : apiName };
}
