/**
 * 远端控制各账号状态的唯一取数源：配置、凭据存在性、按账号问题码、连接器状态、待放行会话。
 *
 * 侧栏「远端控制」的角标要在不进页面时也亮，所以取数从页面提到全局：`AppLayout` 挂常驻的
 * `useRemoteControlStatusSync` 负责轮询，一级页只读这里、改完写回这里，不再自己轮询——同一
 * 时刻只有一个取数源，不会重复请求。
 *
 * 页面上的改动（保存配置、放行、删除）先就地写进来；`epoch` 让一次在飞的旧刷新不会把刚写进
 * 来的结果又盖回去。
 */
import { create } from "zustand";
import {
  getAccountInboundStatus,
  getChannelConfig,
  getConnectorStatus,
  getPendingPeers,
  hasChannelSecret,
} from "../../api/channel";
import type { ChannelConfig, ConnectorStatus, PendingPeer } from "../../generated/commands";
import { logger } from "../../platform/log";
import type { AccountHealthContext } from "./accountHealth";
import { channelFailureOf, type ChannelFailure } from "./channelErrorHuman";
import { accountInboundKey } from "./useAccountInboundMissing";

/** 不在远端控制页时的刷新间隔；页面打开时改用 `CONNECTOR_STATUS_POLL_MS`。 */
export const REMOTE_CONTROL_BACKGROUND_POLL_MS = 60_000;

type Presence = Record<string, boolean>;
type Updater<T> = T | ((previous: T) => T);

export interface RemoteControlStatusState {
  config: ChannelConfig | null;
  loadFailure: ChannelFailure | null;
  secretPresence: Presence;
  accountCodes: ReadonlyMap<string, string>;
  pending: PendingPeer[];
  connector: ConnectorStatus | null;
  /** 正挂着的一级页数量：大于 0 时常驻轮询切到快档。 */
  pageViewers: number;
  /** 本地写入的次数；刷新开始后它变了，就丢弃这次刷新取回的配置 / 凭据 / 会话。 */
  epoch: number;
  /** 全量刷新：五项都取。启动、重新获得焦点、慢档轮询和改动成功后用。 */
  refresh: () => Promise<void>;
  /** 快档刷新：只取会变得快的三项（问题码、连接器、待放行），页面打开时用。 */
  refreshLive: () => Promise<void>;
  refreshAccountCodes: () => Promise<void>;
  refreshConnector: () => Promise<void>;
  refreshPending: () => Promise<void>;
  setConfig: (config: ChannelConfig) => void;
  setPending: (next: Updater<PendingPeer[]>) => void;
  setSecretPresence: (next: Updater<Presence>) => void;
  setConnector: (status: ConnectorStatus | null) => void;
  enterPage: () => void;
  leavePage: () => void;
  /** 换账号后主壳重建：丢掉上一个账号的状态，免得角标短暂显示别人的数。 */
  reset: () => void;
}

const EMPTY_STATUS = {
  config: null,
  loadFailure: null,
  secretPresence: {},
  accountCodes: new Map<string, string>(),
  pending: [],
  connector: null,
} satisfies Partial<RemoteControlStatusState>;

const resolve = <T>(next: Updater<T>, previous: T): T =>
  typeof next === "function" ? (next as (value: T) => T)(previous) : next;

async function presenceOf(config: ChannelConfig): Promise<Presence> {
  const entries = await Promise.all(
    (config.accounts ?? []).map(
      async (account) => [account.account_id, await hasChannelSecret(account.account_id)] as const,
    ),
  );
  return Object.fromEntries(entries);
}

// 同一项同一时刻只发一个请求：常驻轮询、页面挂载和改动后的刷新撞在一起时共用那一次。
// 会被本地写入作废的几项把 `epoch` 带进键里：改动之后的刷新要重新取，不能搭上那次会被丢弃的旧请求。
const inFlight = new Map<string, Promise<void>>();
function once(key: string, task: () => Promise<void>): Promise<void> {
  const running = inFlight.get(key);
  if (running) return running;
  const next = task().finally(() => inFlight.delete(key));
  inFlight.set(key, next);
  return next;
}

export const useRemoteControlStatusStore = create<RemoteControlStatusState>((set, get) => {
  const refreshAccountCodes = () =>
    once("codes", () =>
      getAccountInboundStatus()
        .then((entries) =>
          set({
            accountCodes: new Map(
              entries.map((entry) => [
                accountInboundKey(entry.provider, entry.account_id),
                entry.error_code,
              ]),
            ),
          }),
        )
        // 查询失败保留上一次结果：卡片和角标不该因为一次轮询失败闪烁。
        .catch((reason) => logger.error("[remote-control] account status failed", reason)),
    );

  const refreshConnector = () =>
    once("connector", () =>
      getConnectorStatus()
        .then((connector) => set({ connector }))
        .catch((reason: unknown) => logger.error("[remote-control] status failed", reason)),
    );

  const refreshPending = () => {
    const epoch = get().epoch;
    return once(`pending:${epoch}`, () =>
      getPendingPeers()
        .then((pending) => {
          if (get().epoch === epoch) set({ pending });
        })
        .catch((reason) => logger.error("[remote-control] pending peers failed", reason)),
    );
  };

  const refreshConfig = () => {
    const epoch = get().epoch;
    return once(`config:${epoch}`, async () => {
      try {
        const config = await getChannelConfig();
        if (get().epoch !== epoch) return;
        set({ config, loadFailure: null });
        const secretPresence = await presenceOf(config).catch((reason) => {
          logger.error("[remote-control] secret presence failed", reason);
          return null;
        });
        if (secretPresence && get().epoch === epoch) set({ secretPresence });
      } catch (reason) {
        logger.error("[remote-control] load failed", reason);
        set({ loadFailure: channelFailureOf(reason) });
      }
    });
  };

  const refreshLive = async () => {
    await Promise.all([refreshAccountCodes(), refreshConnector(), refreshPending()]);
  };

  return {
    ...EMPTY_STATUS,
    pageViewers: 0,
    epoch: 0,
    refresh: async () => {
      await Promise.all([refreshConfig(), refreshLive()]);
    },
    refreshLive,
    refreshAccountCodes,
    refreshConnector,
    refreshPending,
    setConfig: (config) => set((s) => ({ config, loadFailure: null, epoch: s.epoch + 1 })),
    setPending: (next) => set((s) => ({ pending: resolve(next, s.pending), epoch: s.epoch + 1 })),
    setSecretPresence: (next) =>
      set((s) => ({ secretPresence: resolve(next, s.secretPresence), epoch: s.epoch + 1 })),
    setConnector: (connector) => set({ connector }),
    enterPage: () => set((s) => ({ pageViewers: s.pageViewers + 1 })),
    leavePage: () => set((s) => ({ pageViewers: Math.max(0, s.pageViewers - 1) })),
    // 不动 `epoch`：一级页可能先于常驻取数挂载（子组件的 effect 先跑），它已发出的请求属于
    // 同一个账号，要能和随后的常驻刷新共用，而不是再发一遍。
    reset: () => set({ ...EMPTY_STATUS, accountCodes: new Map() }),
  };
});

/** 账号健康度的输入；配置还没取到时为 `null`。 */
export function remoteControlHealthContext(
  state: Pick<
    RemoteControlStatusState,
    "config" | "secretPresence" | "accountCodes" | "pending" | "connector"
  >,
): AccountHealthContext | null {
  if (!state.config) return null;
  return {
    config: state.config,
    secretPresence: state.secretPresence,
    accountCodes: state.accountCodes,
    pending: state.pending,
    connector: state.connector,
  };
}

/** 改动成功后让常驻取数立刻对一次账（扫码、重新登录、删账号之后）。 */
export function refreshRemoteControlStatus(): void {
  void useRemoteControlStatusStore.getState().refresh();
}
