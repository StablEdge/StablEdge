/**
 * 发送链路（`sendMessage` → `agent_send_message`）的具名常量。
 */

/**
 * 确认「Host 已登记本轮流」的轮询间隔与次数。`agent_send_message` 要等整条流跑完才返回，
 * 不能拿它的 resolve 当送达；首帧通常更早到，轮询只是兜住 sidecar 迟迟不出首帧的情况。
 * 次数用尽仍未确认就等首帧或命令返回，不会误判为送达。
 */
export const STREAM_REGISTRATION_POLL_MS = 250;
export const STREAM_REGISTRATION_POLL_ATTEMPTS = 40;

/** 用户直接发送撞上 Host 仍在收尾的上一轮流时，横幅用的专门文案（chat 命名空间）。 */
export const THREAD_STREAM_ACTIVE_TEXT_KEY = "errors.codes.threadStreamActive";

/** 额度账本撞锁（`QUOTA_LEDGER_BUSY`）自动重发一次后仍失败时，横幅用的专门文案（chat 命名空间）。 */
export const QUOTA_LEDGER_BUSY_TEXT_KEY = "errors.codes.quotaLedgerBusy";
