/**
 * 包裹声明查询（读 `plugin_chat_chip_list`）：悬停卡、失效态、拖拽预览共用一份缓存。
 *
 * 缓存按「语言 + 插件启用状态指纹」作废：插件列表快照（与「/」能力共用，不另起轮询）里任何
 * 插件的启用状态、版本一变，下一次查询就重读；请求失败不缓存。
 */
import { getLocale } from "../../../i18n";
import { logger } from "../../../platform/log";
import type { PluginRecord } from "../../../generated/commands";
import {
  ensureCapabilitySnapshot,
  useCapabilitySnapshotStore,
} from "../capability-mention/catalog/capabilitySnapshotStore";
import { PLUGIN_CHIP_LOG_TAG } from "./constants";
import type { PluginChatChipDecl } from "./hostTypes";
import { listPluginChatChips } from "./pluginChipHost";

const FINGERPRINT_SEPARATOR = "|";

interface DeclCache {
  key: string;
  request: Promise<PluginChatChipDecl[]>;
}

let cache: DeclCache | null = null;

/** 插件启用状态指纹：id、状态、版本，按 id 排序。 */
export function pluginStateFingerprint(plugins: readonly PluginRecord[]): string {
  return plugins
    .map((record) => [record.plugin_id, record.status, record.version].join(FINGERPRINT_SEPARATOR))
    .sort()
    .join("\n");
}

function cacheKey(): string {
  const { plugins } = useCapabilitySnapshotStore.getState();
  return `${getLocale()}\n${pluginStateFingerprint(plugins)}`;
}

/** 当前全部声明（缓存命中直接返回）。 */
export async function listPluginChipDecls(): Promise<PluginChatChipDecl[]> {
  await ensureCapabilitySnapshot().catch(() => undefined);
  const key = cacheKey();
  if (cache?.key === key) return cache.request;
  const request = listPluginChatChips().then((list) => (Array.isArray(list) ? list : []));
  const entry: DeclCache = { key, request };
  cache = entry;
  request.catch((error: unknown) => {
    logger.warn(`${PLUGIN_CHIP_LOG_TAG} list failed`, { error: String(error) });
    if (cache === entry) cache = null;
  });
  return request;
}

/** 查声明（读 plugin_chat_chip_list，按插件启用状态变化失效缓存）；未声明返回 null。 */
export async function findPluginChipDecl(
  pluginId: string,
  chipId: string,
): Promise<PluginChatChipDecl | null> {
  try {
    const list = await listPluginChipDecls();
    return list.find((decl) => decl.pluginId === pluginId && decl.chipId === chipId) ?? null;
  } catch {
    return null;
  }
}

/** 主动作废（测试与插件安装 / 卸载回调可用）。 */
export function invalidatePluginChipDecls(): void {
  cache = null;
}
