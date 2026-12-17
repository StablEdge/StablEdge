/**
 * 同事派给我、还没接受的任务（Q-135 / B1）的前端状态：读收件箱，筛出待接受的派任务。
 * 待办页「待接入」、侧栏「待办任务」角标、消息中心的待办条目和人员行的标签都读这一份，
 * 所以任何一处接受 / 拒绝后各处一起消掉（Q-139）。
 *
 * 什么时候重拉：登录 / 换号后、同事转发的同步域有变化时、任务有变化时（`useIssueHostEvents`，全局挂载）、
 * 进待办页、打开消息中心；接受 / 拒绝成功后先就地去掉这一条再重拉（`resolve`）。
 * 只读列表、不调详情；唯一写的已读是 `resolve` 时这条的通知（处理掉了就不该再提示）。宿主不可用（非 Tauri 且没有 DEV mock）、个人账号或请求失败时
 * 安静降级：保留上次拿到的，第一次就失败则为空，待办页其余部分照常可用。
 *
 * 不限最近一页（Q-157）。服务端没有「只列派给我的任务」的筛选，一页最多 50 条，所以按页翻整个收件箱，
 * 不逐条查详情：
 * - 每次重拉先读第一页，马上用上（新派来的、刚处理掉的都在这一页）；更早的沿用上次已知的（`mergeFirstPage`）。
 * - 收件箱不止一页时再把后面的页翻完，用整箱的结果替换。整箱翻页同一账号同时只有一趟，翻过之后
 *   `OFFER_FULL_SCAN_INTERVAL_MS` 以内不再翻；途中再来的重拉只读第一页，不会打断它。
 * - 所以更早的任务被对方撤回、或在别的设备上处理掉，最迟要等下一次整箱翻页才消失；这期间点开它，
 *   弹窗会说明「已被撤回或内容已过期」。
 *
 * 同一份列表顺带筛出「我拒绝的」（待办历史 F4，`declinedOffers`），给「已结束」页签用；读法、合并
 * 规则和待接受的一样，只是不受 `resolve` 的就地去掉影响（拒绝成功后它正好该出现在这里）。
 */
import { useMemo } from "react";
import { create } from "zustand";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../../platform/accountScope";
import { isTauriRuntime } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import type { ShareListItem, SharePage } from "../../../generated/commands";
import { COLLEAGUE_ASSIGN_ENABLED } from "../assignee/constants";
import { useIntakeStore } from "../intake/intakeStore";
import { declinedOffersOf, mergeDeclinedFirstPage, type DeclinedOffer } from "./declinedOffers";
import { mergeFirstPage, pendingOffersOf, visibleOffers, type PendingOffer } from "./pendingOffers";
import {
  OFFER_FULL_SCAN_INTERVAL_MS,
  OFFER_FULL_SCAN_MAX_PAGE,
  OFFER_REFRESH,
  type OfferRefreshMode,
} from "./pendingOffersConstants";

interface PendingOffersState {
  offers: readonly PendingOffer[];
  /** 我拒绝的派任务（F4），拒绝得晚的在前。 */
  declined: readonly DeclinedOffer[];
  /** 待办页里点开的那一条（弹窗）；null = 没开。 */
  selectedShareUuid: string | null;
  /** 「已结束」里点开的那条我拒绝的（只读卡）；null = 没开。 */
  selectedDeclinedUuid: string | null;
  /** 重拉；`mode` 见 `OFFER_REFRESH`，不传按 auto。 */
  refresh: (mode?: OfferRefreshMode) => Promise<void>;
  /** 接受 / 拒绝成功后：先就地去掉这一条、把它的通知标已读（各处提示立刻消掉），再重拉。 */
  resolve: (shareUuid: string) => Promise<void>;
  select: (shareUuid: string | null) => void;
  selectDeclined: (shareUuid: string | null) => void;
}

const NO_OFFERS: readonly PendingOffer[] = [];
const NO_DECLINED: readonly DeclinedOffer[] = [];
const NO_INTAKE: readonly never[] = [];
const NO_ITEMS: readonly ShareListItem[] = [];

function listInbox(page: number): Promise<SharePage> {
  return TEAM_SHARE.listInbox(page);
}

/** 第一页是不是已经是整个收件箱。服务端没给总数（旧版）时按「是」算，退回只看第一页。 */
function coversInbox(first: SharePage): boolean {
  return first.items.length === 0 || !(first.total > first.items.length);
}

/**
 * 接着第一页把后面的页读完，返回整箱的列表项。读到哪一页为止按页码和最新的总数算，不按已读到的条数算：
 * 翻页途中有新消息进来时后面的页会整体后移、读到重复的，按条数算会少读最后几条。
 */
async function readWholeInbox(
  first: SharePage,
  sameAccount: () => boolean,
): Promise<ShareListItem[]> {
  const items = [...first.items];
  let total = first.total;
  const firstPage = TEAM_SHARE.inboxFirstPage;
  const pageSize = TEAM_SHARE.inboxPageSize;
  for (
    let page = firstPage + 1;
    (page - firstPage) * pageSize < total && page <= OFFER_FULL_SCAN_MAX_PAGE;
    page += 1
  ) {
    const next = await listInbox(page);
    // 换号了就不再往下翻（再翻读到的是新账号的收件箱），结果由调用方丢弃。
    if (next.items.length === 0 || !sameAccount()) break;
    items.push(...next.items);
    total = next.total;
  }
  return items;
}

export const usePendingOffersStore = create<PendingOffersState>()((set, get) => {
  /** 第一页只认最后一次发起的重拉：早发出、晚回来的旧结果不能把刚去掉的那条又带回来。 */
  let latest = 0;
  /** 最近一次用上的第一页；整箱翻完时拿它盖在上面，第一页里的始终以最新一次为准。 */
  let latestFirstPage: readonly ShareListItem[] = NO_ITEMS;
  /** 现在这份列表是哪个账号的；换号后上一个账号的不能当「已知的更早任务」沿用。 */
  let offersGeneration: number | null = null;
  /** 有一次 auto 重拉还没轮到翻整箱（它的第一页被更晚的重拉顶掉了）：记着，下一个第一页回来时补上。 */
  let scanWanted = false;
  /** 最近一次整箱翻页是哪个账号、什么时候开始的。 */
  let lastScan: { generation: number; startedAt: number } | null = null;
  /** 正在进行的整箱翻页属于哪个账号；null = 没有在翻。 */
  let scanningGeneration: number | null = null;
  /** 整箱翻页途中接受 / 拒绝掉的：翻完时不能把它们带回来。 */
  const resolvedMidScan = new Set<string>();

  const scanDue = (generation: number): boolean => {
    if (scanningGeneration === generation) return false;
    if (lastScan === null || lastScan.generation !== generation) return true;
    return Date.now() - lastScan.startedAt >= OFFER_FULL_SCAN_INTERVAL_MS;
  };

  const scanWholeInbox = async (generation: number, first: SharePage): Promise<void> => {
    lastScan = { generation, startedAt: Date.now() };
    scanningGeneration = generation;
    resolvedMidScan.clear();
    try {
      const sameAccount = () => isCurrentAccountScopeGeneration(generation);
      const items = await readWholeInbox(first, sameAccount);
      if (!sameAccount()) return;
      const found = pendingOffersOf(items).filter((offer) => !resolvedMidScan.has(offer.shareUuid));
      set({
        offers: mergeFirstPage(found, latestFirstPage),
        declined: mergeDeclinedFirstPage(declinedOffersOf(items), latestFirstPage),
      });
    } catch (error) {
      // 没翻完就断了：不算翻过，下一次 auto 重拉再来。
      if (lastScan?.generation === generation) lastScan = null;
      throw error;
    } finally {
      // 换号后新账号可能已经开始了自己的一趟，别把它的标记清掉。
      if (scanningGeneration === generation) scanningGeneration = null;
    }
  };

  return {
    offers: NO_OFFERS,
    declined: NO_DECLINED,
    selectedShareUuid: null,
    selectedDeclinedUuid: null,

    refresh: async (mode = OFFER_REFRESH.AUTO) => {
      const seq = ++latest;
      try {
        if (!COLLEAGUE_ASSIGN_ENABLED) return;
        if (!isTauriRuntime() && !TEAM_SHARE.isDevMockEnabled()) return;
        if (mode === OFFER_REFRESH.AUTO) scanWanted = true;
        const generation = currentAccountScopeGeneration();
        const first = await listInbox(TEAM_SHARE.inboxFirstPage);
        if (seq !== latest || !isCurrentAccountScopeGeneration(generation)) return;
        const whole = coversInbox(first);
        const sameAccount = offersGeneration === generation;
        latestFirstPage = first.items;
        offersGeneration = generation;
        const fresh = whole || !sameAccount;
        set((state) => ({
          offers: fresh ? pendingOffersOf(first.items) : mergeFirstPage(state.offers, first.items),
          declined: fresh
            ? declinedOffersOf(first.items)
            : mergeDeclinedFirstPage(state.declined, first.items),
        }));
        const scan = scanWanted && !whole && scanDue(generation);
        // 第一页已经是整箱、马上去翻、或刚翻过不久：都不用再记着。
        scanWanted = false;
        if (scan) await scanWholeInbox(generation, first);
      } catch (error) {
        logger.debug("[issues] 待接受的派任务拉取失败，保留上次的列表:", error);
      }
    },

    resolve: async (shareUuid) => {
      if (scanningGeneration !== null) resolvedMidScan.add(shareUuid);
      latestFirstPage = latestFirstPage.filter((item) => item.share_uuid !== shareUuid);
      set((state) => ({
        offers: state.offers.filter((offer) => offer.shareUuid !== shareUuid),
      }));
      // 「派来 1 个任务」的通知只在打开时才算已读；直接在待办页处理掉时也要标，否则提示条一直挂着。
      TEAM_SHARE.readResolvedNotifications(shareUuid);
      await get().refresh(OFFER_REFRESH.FIRST_PAGE);
    },

    select: (shareUuid) => set({ selectedShareUuid: shareUuid }),
    selectDeclined: (shareUuid) => set({ selectedDeclinedUuid: shareUuid }),
  };
});

/** 要在待办里单列的待接受任务（已去掉由待接入代表的，见 `visibleOffers`）。 */
export function usePendingOffers(): readonly PendingOffer[] {
  const offers = usePendingOffersStore((state) => state.offers);
  const intake = useIntakeStore((state) => state.listing?.items);
  return useMemo(() => visibleOffers(offers, intake ?? NO_INTAKE), [offers, intake]);
}
