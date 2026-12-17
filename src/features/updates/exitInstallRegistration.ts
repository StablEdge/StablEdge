/**
 * 退出时静默安装（应用内更新 U2）的界面一侧：算出「用户退出时要不要装、装哪一版」，
 * 并让宿主的登记始终和这个结果一致。宿主那一侧见 `src-tauri/src/update_exit_install`。
 *
 * 宿主只存「允许安装的版本号」，其余判断都在这里：只要有一项条件不再满足
 * （用户关了「自动更新」、策略重新拉取后不允许了、发现了更新的版本），就立刻解除登记。
 */
import { CMD } from "../../platform/commands";
import { invokeCommand } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { isMainWindow } from "../../platform/windowIdentity";
import { isAutoUpdateEnabled, subscribeAutoUpdatePreference } from "./autoUpdatePreference";
import { useUpdateStore } from "./updateStore";
import type { UpdateState } from "./updateTypes";

type ExitInstallUpdateState = Pick<
  UpdateState,
  "readyVersion" | "latestVersion" | "forceUpdate" | "silentInstall" | "inRollout"
>;

/**
 * 用户退出时要不要静默安装：要就返回那一版的版本号，不要返回 null。
 * 必须全部满足：安装包已经下好；它就是最近一次检查到的那一版；不是强制更新（强制更新走弹窗）；
 * 服务端允许这一版静默安装；本机轮到了放量；用户开着「自动更新」。
 */
export function exitInstallVersion(
  update: ExitInstallUpdateState,
  autoUpdate: boolean,
): string | null {
  const { readyVersion } = update;
  if (!readyVersion || readyVersion !== update.latestVersion) return null;
  if (update.forceUpdate || !update.silentInstall || !update.inRollout || !autoUpdate) return null;
  return readyVersion;
}

type SendExitInstallVersion = (version: string | null) => Promise<void>;

/** 还没告诉过宿主，或者上一次没送到：下一次不管值是什么都要送。 */
const NOT_SENT = Symbol("exit-install-not-sent");

/**
 * 把「要登记的版本」送给宿主，返回的函数可以随便多次调用：
 * - 值没变不重复送；
 * - 一次只送一条，送的过程中值又变了，送完接着送最新的，所以宿主最后停在最新值上；
 * - 送失败只记日志，下一次调用（每次检查更新都会触发）无条件重送。
 */
export function createExitInstallSync(
  send: SendExitInstallVersion,
): (version: string | null) => Promise<void> {
  let wanted: string | null = null;
  let sent: string | null | typeof NOT_SENT = NOT_SENT;
  let draining = false;

  async function drain(): Promise<void> {
    if (draining) return;
    draining = true;
    try {
      while (sent !== wanted) {
        const next = wanted;
        await send(next);
        sent = next;
      }
    } catch (error) {
      sent = NOT_SENT;
      logger.warn(`同步退出时静默安装的登记失败，下次检查更新时重试: ${String(error)}`);
    } finally {
      draining = false;
    }
  }

  return (version) => {
    wanted = version;
    return drain();
  };
}

function sendExitInstallVersion(version: string | null): Promise<void> {
  return invokeCommand<void>(CMD.UPDATE_EXIT_INSTALL_SET, { version });
}

const NOTHING_TO_STOP = (): void => undefined;

/**
 * 开始同步登记，返回停止的函数。只有主窗口做：后台下载只在主窗口跑，别的窗口手里没有安装包，
 * 宿主也只接受主窗口的登记。
 *
 * 停止时不解除登记：应用退出时窗口先销毁，那时解除等于把这个功能关掉。
 * 窗口重新加载后会再跑一遍这里，第一次同步就把宿主对齐到新的状态。
 */
export function startExitInstallRegistration(): () => void {
  if (!isMainWindow()) return NOTHING_TO_STOP;

  const request = createExitInstallSync(sendExitInstallVersion);
  const sync = () => {
    const state = useUpdateStore.getState();
    // Linux 不做退出时静默安装（装包要弹系统授权框）：一律送「解除」，宿主那边也只认解除。
    void request(state.hostInstaller ? null : exitInstallVersion(state, isAutoUpdateEnabled()));
  };

  sync();
  const stopStore = useUpdateStore.subscribe(sync);
  const stopPreference = subscribeAutoUpdatePreference(sync);
  return () => {
    stopStore();
    stopPreference();
  };
}
