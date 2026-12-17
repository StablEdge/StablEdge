/**
 * 插件卡数据（方案 §4.3 第 5 条）：渲染时不等宿主，先用上次拉到的列表；每次空白页挂载拉一次，
 * 新结果只写进缓存，下次打开空白页才生效，免得卡片在眼前跳。第一次（还没有缓存）拉到就直接用。
 * 例外：点卡时宿主说这张卡已失效 / 授权已收回，调 `refreshPluginStarterCards` 立即重拉并换上，
 * 让那张卡当场消失；插件装好、启停、升级、授权变化（生命周期事件）也一样，并在稍后补拉一次
 * 接住刚冷启动的 Worker 给的动态卡。插件之间的先后宿主已按最近使用排好，这里只过滤。
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { PluginStarterCard } from "../../../generated/commands";
import { getLocale } from "../../../i18n";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { listenPluginLifecycleEvent } from "../../../platform/listen";
import { logger } from "../../../platform/log";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { PREF_KEY_EXAMPLES_PLUGINS, pluginsTurnedOff, useExampleTogglePref } from "./examplePrefs";
import { PLUGIN_CARD_LIFECYCLE_REFETCH_MS, PLUGIN_CARD_LOG_TAG } from "./pluginCardConstants";
import { pluginCandidatesOf, type PluginCandidate } from "./pluginCards";

const EMPTY_CARDS: readonly PluginStarterCard[] = Object.freeze([]);
const ID_LIST_SEPARATOR = "\n";

/** locale → 上次拉到的列表。 */
const listCache = new Map<string, readonly PluginStarterCard[]>();

/** 每次强制重拉加一；挂着的空白页据此重拉并直接换上新列表。 */
let refreshSeq = 0;
const refreshListeners = new Set<() => void>();
const subscribeRefresh = (listener: () => void) => {
  refreshListeners.add(listener);
  return () => {
    refreshListeners.delete(listener);
  };
};
const readRefreshSeq = () => refreshSeq;

/** 点卡得知列表已过时（卡失效、授权收回）：清掉缓存，让眼前的空白页立即重拉。 */
export function refreshPluginStarterCards(): void {
  listCache.clear();
  refreshSeq += 1;
  refreshListeners.forEach((listener) => listener());
}

/** 还没订阅时为 null；订了以后是「退订函数」的 Promise，订阅失败时里面是 null。 */
let lifecycleOff: Promise<(() => void) | null> | null = null;
let followUpTimer: ReturnType<typeof setTimeout> | null = null;

/** 插件生命周期变化：当场重拉，稍后再补拉一次；连续几条事件只留最后一次补拉。 */
function onPluginLifecycle(): void {
  refreshPluginStarterCards();
  if (followUpTimer !== null) clearTimeout(followUpTimer);
  followUpTimer = setTimeout(() => {
    followUpTimer = null;
    refreshPluginStarterCards();
  }, PLUGIN_CARD_LIFECYCLE_REFETCH_MS);
}

/**
 * 首次用到插件卡时订阅一次，之后不退订：空白页没开着时也要清缓存，下次一打开就是新列表。
 * 订阅失败只降级为「不自动刷新」。
 */
function ensureLifecycleRefresh(): void {
  if (lifecycleOff) return;
  lifecycleOff = Promise.resolve()
    .then(() => listenPluginLifecycleEvent(onPluginLifecycle))
    .catch((error: unknown) => {
      logger.warn(`${PLUGIN_CARD_LOG_TAG} plugin lifecycle listen failed`, {
        error: String(error),
      });
      return null;
    });
}

/** 测试用：清掉缓存、补拉计时，并退掉生命周期订阅。 */
export function resetPluginStarterCardsCache(): void {
  listCache.clear();
  if (followUpTimer !== null) clearTimeout(followUpTimer);
  followUpTimer = null;
  const off = lifecycleOff;
  lifecycleOff = null;
  void off?.then((unlisten) => unlisten?.());
}

export function usePluginStarterCards(enabled: boolean): readonly PluginStarterCard[] {
  // 只为切换语言时重渲染；语言本身按应用口径取（不认识的回退到默认语言）。
  useTranslation();
  const locale = getLocale();
  const seq = useSyncExternalStore(subscribeRefresh, readRefreshSeq);
  const [shown, setShown] = useState(() => ({ locale, cards: listCache.get(locale) }));

  useEffect(() => {
    if (enabled) ensureLifecycleRefresh();
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const hadCache = listCache.has(locale);
    void invokeCmd(CMD.PLUGIN_STARTER_CARDS_LIST, { locale })
      .then((next) => {
        listCache.set(locale, next);
        if (alive && !hadCache) setShown({ locale, cards: next });
      })
      .catch((error: unknown) => {
        // 拉不到就沿用缓存（没有缓存就没有插件卡），不打扰用户。
        logger.warn(`${PLUGIN_CARD_LOG_TAG} starter list unavailable`, { error: String(error) });
      });
    return () => {
      alive = false;
    };
  }, [enabled, locale, seq]);

  if (!enabled) return EMPTY_CARDS;
  const cards = shown.locale === locale ? shown.cards : listCache.get(locale);
  return cards ?? EMPTY_CARDS;
}

/** 单独关掉的插件，拼成稳定的字符串再订阅，别的偏好变了不跟着重算。 */
function useTurnedOffPlugins(): ReadonlySet<string> {
  const joined = useUiPreferences((s) =>
    [...pluginsTurnedOff(s.values)].sort().join(ID_LIST_SEPARATOR),
  );
  return useMemo(() => new Set(joined ? joined.split(ID_LIST_SEPARATOR) : []), [joined]);
}

/** 过滤后的插件卡（保持宿主排好的插件先后）；轮流取和上限在 buildExampleSlots 里做。 */
export function usePluginCandidates(hidden: ReadonlySet<string>): PluginCandidate[] {
  const enabled = useExampleTogglePref(PREF_KEY_EXAMPLES_PLUGINS);
  const cards = usePluginStarterCards(enabled);
  const pluginsOff = useTurnedOffPlugins();
  // 「现在」只定一次：过期判断按它，同一页里不跳。
  const [now] = useState(() => Date.now());

  return useMemo(
    () => pluginCandidatesOf({ cards, enabled, pluginsOff, hidden, now }),
    [cards, enabled, pluginsOff, hidden, now],
  );
}
