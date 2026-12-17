/**
 * 手机随行：模型目录与对话的模型 / 档位 / 模式（docs/手机随行配对方案.md §6.6）。
 *
 * 纯函数。目录与桌面输入框里的模型选择器一致：同一份 `models`、同样的分组顺序（专属在前，
 * 其余按厂商首次出现的顺序归并）、同样的档位排序与默认档解析。档位在协议里用**显示文字**，
 * 与桌面选择器上看到的一样；手机发回来时按显示文字（也接受档位 id）换回 id。
 */
import type { ChatModel, ThinkingEffort } from "../../stores/modelCatalog";
import { resolveModelEffort } from "../../stores/modelCatalog";

/** 桌面档位切换器的全部取值（`UiChatMode`）。 */
export const MOBILE_MODES = ["agent", "complex", "chat", "plan", "task", "focus"] as const;
export type MobileMode = (typeof MOBILE_MODES)[number];
/** 手机上不能切进去的模式：专注要在桌面上写好提示词才能开始。 */
export const DESKTOP_ONLY_MODES: ReadonlySet<string> = new Set(["focus"]);

export type MobileModel = {
  key: string;
  name: string;
  vendor?: string;
  efforts?: string[];
  default_effort?: string;
};

export type MobileModelCatalog = {
  etag: string;
  items: MobileModel[];
  default_key?: string;
};

export type CatalogHelpers = {
  /** 选择器左栏的分组名（厂商或「专属」）。 */
  vendorOf: (model: ChatModel) => string;
  isDedicated: (model: ChatModel) => boolean;
  /** 选择器档位的展示顺序。 */
  sortEfforts: (efforts: ThinkingEffort[]) => ThinkingEffort[];
};

export function isMobileMode(value: unknown): value is MobileMode {
  return typeof value === "string" && (MOBILE_MODES as readonly string[]).includes(value);
}

/** 与选择器一致的顺序：专属组在前，其余按厂商首次出现的顺序归并。 */
function orderLikeSelector(models: ChatModel[], helpers: CatalogHelpers): ChatModel[] {
  const dedicated = models.filter(helpers.isDedicated);
  const groups = new Map<string, ChatModel[]>();
  for (const model of models) {
    if (helpers.isDedicated(model)) continue;
    const vendor = helpers.vendorOf(model);
    const group = groups.get(vendor);
    if (group) group.push(model);
    else groups.set(vendor, [model]);
  }
  return [...dedicated, ...[...groups.values()].flat()];
}

function effortLabel(model: ChatModel, effortId: string | null): string | undefined {
  if (!effortId) return undefined;
  return model.thinkingEfforts?.find((effort) => effort.id === effortId)?.display_name;
}

/** 内容哈希（FNV-1a 32 位）：同一份目录无论何时算都一样，重启后 etag 不变。 */
export function contentEtag(value: unknown): string {
  const text = JSON.stringify(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function modelCatalog(
  models: ChatModel[],
  effortByModel: Record<string, string>,
  selectedModelKey: string,
  helpers: CatalogHelpers,
): MobileModelCatalog {
  const items = orderLikeSelector(models, helpers).map((model): MobileModel => {
    const efforts = helpers.sortEfforts(model.thinkingEfforts ?? []).map((e) => e.display_name);
    const item: MobileModel = {
      key: model.key,
      name: model.displayName || model.label || model.key,
      vendor: helpers.vendorOf(model),
    };
    if (efforts.length > 0) {
      item.efforts = efforts;
      const current = effortLabel(model, resolveModelEffort(models, model.key, effortByModel));
      if (current) item.default_effort = current;
    }
    return item;
  });
  const defaultKey = models.some((model) => model.key === selectedModelKey)
    ? selectedModelKey
    : undefined;
  const catalog: Omit<MobileModelCatalog, "etag"> = defaultKey
    ? { items, default_key: defaultKey }
    : { items };
  return { etag: contentEtag(catalog), ...catalog };
}

/** 对话当前生效的模型 key 与档位（显示文字）；模型不在目录里时都为 null。 */
export function conversationModel(
  models: ChatModel[],
  modelKey: string,
  effortByModel: Record<string, string>,
): { model_key: string | null; effort: string | null } {
  const model = models.find((candidate) => candidate.key === modelKey);
  if (!model) return { model_key: null, effort: null };
  const effort = effortLabel(model, resolveModelEffort(models, modelKey, effortByModel));
  return { model_key: model.key, effort: effort ?? null };
}

/** 手机给的档位（显示文字或 id）→ 该模型的档位 id；对不上返回 null。 */
export function effortIdFor(model: ChatModel, input: string): string | null {
  const efforts = model.thinkingEfforts ?? [];
  const wanted = input.trim();
  return (
    efforts.find((effort) => effort.display_name === wanted)?.id ??
    efforts.find((effort) => effort.id === wanted)?.id ??
    null
  );
}
