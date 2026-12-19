/**
 * 系统钥匙串存不了登录会话时的提示，和点登录时的那一次准备（只在 Linux 上）。
 *
 * 宿主分三种码：没有钥匙串（`AUTH_KEYRING_UNAVAILABLE`）、钥匙串锁着
 * （`AUTH_KEYRING_LOCKED`），以及其余的存取失败（`AUTH_SESSION_OP_FAILED`）。前两种
 * 只有 Linux 会报，细分原因在 `details.key`。存不了就不让登录，不改存到别处。
 */
import { tAuth } from "../i18n/t";
import { KEYRING_REASON } from "../platform/authErrorCodes";
import { LINUX_CMD } from "../platform/linuxCommands";
import { ERROR_CODE } from "../platform/errorCodes";
import { isLinuxHost } from "../platform/hostPlatform";
import { CommandError, invokeCmd } from "../platform/invoke";
import { loadHistory } from "./authPersistence";

/**
 * 前端等「准备钥匙串」的上限。宿主自己的时限是解锁框 120 秒再加 10 秒
 * （`commands/auth.rs` 的 `KEYRING_PREPARE_DEADLINE`），这里多留 20 秒，
 * 只防宿主那头意外不回：登录按钮不许无限转圈。
 */
export const KEYRING_PREPARE_TIMEOUT_MS = 150_000;

/** 前端兜底超时时合成的错误说明，只进日志，不给用户看。 */
const PREPARE_TIMED_OUT_MESSAGE = "keyring prepare did not answer in time";

/** 钥匙串错误归成的两类状态：用户要去系统里装/建，还是去解锁。 */
const KEYRING_STATE = {
  MISSING: "missing",
  LOCKED: "locked",
} as const;

type KeyringState = (typeof KEYRING_STATE)[keyof typeof KEYRING_STATE];

/** 登录页上的话：两类状态，加上其余存取失败的那句老话。 */
export const LOGIN_KEYRING_TEXT_KEY = {
  [KEYRING_STATE.MISSING]: "error.keyringMissing",
  [KEYRING_STATE.LOCKED]: "error.keyringLocked",
  generic: "error.keyringUnavailable",
} as const;

/** 启动时恢复会话读不了钥匙串：已经退回登录页，告诉用户为什么。 */
export const RESTORE_KEYRING_TEXT_KEY = {
  [KEYRING_STATE.MISSING]: "error.restoreKeyringMissing",
  [KEYRING_STATE.LOCKED]: "error.restoreKeyringLocked",
} as const;

/**
 * 「还没建默认钥匙串」归到「锁着」那一类：两种都是去系统的密码管理工具里处理，
 * 提示里两种情况都写了。其余 `AUTH_KEYRING_UNAVAILABLE`（没有服务、写了读不回）归「没有」。
 */
function keyringState(e: unknown): KeyringState | null {
  if (!CommandError.is(e)) return null;
  if (e.code === ERROR_CODE.AUTH_KEYRING_LOCKED) return KEYRING_STATE.LOCKED;
  if (e.code !== ERROR_CODE.AUTH_KEYRING_UNAVAILABLE) return null;
  return e.details?.key === KEYRING_REASON.NO_DEFAULT_KEYRING
    ? KEYRING_STATE.LOCKED
    : KEYRING_STATE.MISSING;
}

/** 是钥匙串的错就给出登录页该显示的那句话，不是就给 `null`。 */
export function keyringErrorMessage(e: unknown): string | null {
  const state = keyringState(e);
  if (state) return tAuth(LOGIN_KEYRING_TEXT_KEY[state]);
  if (CommandError.is(e) && e.code === ERROR_CODE.AUTH_SESSION_OP_FAILED) {
    return tAuth(LOGIN_KEYRING_TEXT_KEY.generic);
  }
  return null;
}

/** 启动恢复会话撞上钥匙串没有或锁着时的提示；别的错误给 `null`，沿用原来的静默回登录页。 */
export function restoreKeyringMessage(e: unknown): string | null {
  const state = keyringState(e);
  return state ? tAuth(RESTORE_KEYRING_TEXT_KEY[state]) : null;
}

/** 本机登录过没有：登录成功才写登录历史（非机密，在 localStorage），有记录就是登录过。 */
function hasLoggedInBefore(): boolean {
  const history: unknown = loadHistory();
  return Array.isArray(history) && history.length > 0;
}

/**
 * 启动恢复会话时登录页上要不要说钥匙串的事：只对登录过的机器说（`restoreKeyringMessage` 的话）。
 * 从没登录过就没有「上次保存的登录会话」，全新安装一打开就报读不到是误报；钥匙串的事等用户点登录时
 * 由 `prepareKeyringForLogin` 去说。
 */
export function restoreKeyringNotice(e: unknown): string | null {
  const message = restoreKeyringMessage(e);
  return message && hasLoggedInBefore() ? message : null;
}

function prepareTimedOutError(): CommandError {
  return new CommandError({
    code: ERROR_CODE.AUTH_KEYRING_LOCKED,
    message: PREPARE_TIMED_OUT_MESSAGE,
    retryable: false,
    details: { key: KEYRING_REASON.CALL_TIMED_OUT },
  });
}

/**
 * 点登录后、发出账号密码之前，让宿主把钥匙串准备好（只在 Linux 上）。
 *
 * 钥匙串锁着时宿主会请系统弹一次解锁框，这是唯一会弹框的地方：只在用户点了登录时走，
 * 启动和后台恢复都不走。没有钥匙串、没解开、超时都把错误抛出去，调用方在发请求之前停下，
 * 没有任何要回收的东西。准备本身出了别的错也一样拦下：存不了会话就不让登录。
 */
export async function prepareKeyringForLogin(): Promise<void> {
  if (!isLinuxHost()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(prepareTimedOutError()), KEYRING_PREPARE_TIMEOUT_MS);
  });
  try {
    await Promise.race([invokeCmd(LINUX_CMD.AUTH_KEYRING_PREPARE), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
