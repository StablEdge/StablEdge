import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { requireAccountScopeToken } from "../../platform/accountScope";
import type {
  ChannelConfig,
  ConnectorAccountConfig,
  ConnectorProvider,
  PendingPeer,
  RemotePermission,
  WechatQrCode,
  WechatQrPoll,
} from "../../generated/commands";

export const getChannelConfig = (): Promise<ChannelConfig> => invokeCmd(CMD.CHANNEL_CONFIG_GET);

export const setChannelConfig = (config: ChannelConfig): Promise<ChannelConfig> =>
  invokeCmd(CMD.CHANNEL_CONFIG_SET, { config, scopeToken: requireAccountScopeToken() });

/** 接入向导专用：账号配置与凭据同进同退，失败不留下半配置账号。 */
export const createChannelAccount = (
  account: ConnectorAccountConfig,
  secret: string,
): Promise<ChannelConfig> =>
  invokeCmd(CMD.CHANNEL_ACCOUNT_CREATE, {
    account,
    secret,
    scopeToken: requireAccountScopeToken(),
  });

/** 删除账号并同步清理 keyring、pending peers 与 Connector 内存凭据。 */
export const deleteChannelAccount = (
  provider: ConnectorProvider,
  accountId: string,
): Promise<ChannelConfig> =>
  invokeCmd(CMD.CHANNEL_ACCOUNT_DELETE, {
    provider,
    accountId,
    scopeToken: requireAccountScopeToken(),
  });

/** 写入某账号的 provider 凭据；空串即清除。凭据只进 OS keyring，前端读不回来。 */
export const setChannelSecret = (accountId: string, secret: string): Promise<void> =>
  invokeCmd(CMD.CHANNEL_SECRET_SET, {
    accountId,
    secret,
    scopeToken: requireAccountScopeToken(),
  });

/** 只回"是否已录入"，不回凭据本身。 */
export const hasChannelSecret = (accountId: string): Promise<boolean> =>
  invokeCmd(CMD.CHANNEL_SECRET_PRESENT, { accountId });

/** 名单外的人来敲门的记录；只有路由标识，没有消息正文。 */
export const getPendingPeers = (): Promise<PendingPeer[]> => invokeCmd(CMD.CHANNEL_PENDING_PEERS);

/** 放行一个会话：写进该账号名单并立即生效。 */
export const approvePeer = (accountId: string, peerId: string): Promise<ChannelConfig> =>
  invokeCmd(CMD.CHANNEL_PEER_APPROVE, {
    accountId,
    peerId,
    scopeToken: requireAccountScopeToken(),
  });

/** 忽略一次敲门：只清列表，不写名单；对方再发消息会重新出现。 */
export const ignorePeer = (accountId: string, peerId: string): Promise<PendingPeer[]> =>
  invokeCmd(CMD.CHANNEL_PEER_IGNORE, { accountId, peerId });

/** 任务图远端节点：把文本发到该账号已放行会话。 */
export const sendChannelText = (
  provider: ConnectorProvider | string,
  accountId: string,
  peerId: string,
  text: string,
): Promise<void> => invokeCmd(CMD.CHANNEL_SEND_TEXT, { provider, accountId, peerId, text });

/** 取一张微信登录二维码（已在宿主侧画成 SVG）并开一次扫码会话。 */
export const startWechatQr = (): Promise<WechatQrCode> => invokeCmd(CMD.CHANNEL_WECHAT_QR_START);

/**
 * 轮询一轮扫码状态。
 *
 * 服务端会 hold 住这个请求最多约 35 秒，所以拿到结果后可以立刻再调一次，不需要自己加间隔；
 * 加了反而会让"已扫码"这类状态迟到。`verifyCode` 是用户从手机上抄来的数字配对码。
 *
 * `sessionId` 认的是"哪一张码"。宿主只保留最新的一次扫码，带上它，一次过期的取码就不会
 * 让宿主去问另一张码的状态——那种错配在界面上和"还没人扫"完全一样。
 */
export const pollWechatQr = (
  sessionId: string,
  verifyCode: string | null = null,
): Promise<WechatQrPoll> => invokeCmd(CMD.CHANNEL_WECHAT_QR_POLL, { sessionId, verifyCode });

/** 放弃这次扫码；已确认但没建号的凭据也一并丢掉。只取消 `sessionId` 那一次。 */
export const cancelWechatQr = (sessionId: string): Promise<void> =>
  invokeCmd(CMD.CHANNEL_WECHAT_QR_CANCEL, { sessionId });

/** 用刚扫到的凭据建账号；账号 id 与会话名单都来自扫码结果，前端不需要填。 */
export const createWechatAccount = (
  permission: RemotePermission,
  modelKey: string,
): Promise<ChannelConfig> =>
  invokeCmd(CMD.CHANNEL_WECHAT_ACCOUNT_CREATE, {
    permission,
    modelKey,
    scopeToken: requireAccountScopeToken(),
  });

/**
 * 已有微信卡片重新扫码：在 `accountId` 这张卡片上原位换凭据，卡片数量与全部设置不变。
 *
 * `modelKey` 只在账号原本没选模型时生效。扫码人换了微信号时宿主报
 * `CHANNEL_REAUTH_IDENTITY_CHANGED`（旧名 `CHANNEL_WECHAT_REAUTH_IDENTITY_CHANGED`），凭据暂存着：用户确认替换就以
 * `confirmIdentityChange = true` 重调，选「新增一张」就改调 {@link createWechatAccount}。
 */
export const reauthorizeWechatAccount = (
  accountId: string,
  modelKey: string | null,
  confirmIdentityChange: boolean,
): Promise<ChannelConfig> =>
  invokeCmd(CMD.CHANNEL_WECHAT_ACCOUNT_REAUTHORIZE, {
    accountId,
    modelKey,
    confirmIdentityChange,
    scopeToken: requireAccountScopeToken(),
  });

export const startConnector = () => invokeCmd(CMD.CHANNEL_CONNECTOR_START);
export const getConnectorStatus = () => invokeCmd(CMD.CHANNEL_CONNECTOR_STATUS);
/** 没有收消息连接的账号（目前只有飞书按账号上报）；连接器未运行时为空。 */
export const getAccountInboundStatus = () => invokeCmd(CMD.CHANNEL_ACCOUNT_INBOUND_STATUS);
export const stopConnector = () => invokeCmd(CMD.CHANNEL_CONNECTOR_STOP);

/**
 * 账号或凭据变化后重载 Connector。
 *
 * Connector 的启动帧是凭据进入子进程内存的唯一入口；对已运行进程再次调用 start
 * 只会返回当前状态，因此必须先停止旧进程，新增账号才会真正建立监听连接。
 */
export const restartConnector = async () => {
  await stopConnector();
  return startConnector();
};
