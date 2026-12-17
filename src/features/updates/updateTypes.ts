/**
 * 应用内更新的状态类型。状态机与各动作的前置条件见 `docs/安装器与更新方案.md` §5.5。
 */
import type { UpdateMode } from "../../api/updatePolicyConstants";

export type UpdateCheckTrigger = "startup" | "periodic" | "manual";

/**
 * - `available`：发现新版本，安装包还没就绪。宿主后台下载期间也是这个状态：后台下载不占界面。
 *   只提示的版本（`updateMode` 为 `notify`）一直停在这里。
 * - `downloading`：前台「下载并安装」正在下载，界面显示进度。
 * - `ready`：安装包已由宿主下载、验签并落盘，等用户点「重启并更新」；此时 `readyVersion` 非空。
 * - `installing`：正在调起安装器，随后重启。
 */
export type UpdateStatus =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "ready"
  | "installing"
  | "error";

/**
 * 配图地址是 DAB 现签的 OSS GET URL（600s 有效），检查更新拿到的那份到开窗时可能已过期。
 * 只有 `fresh`（本次开窗重新拉取 policy 成功）时才允许交给灯箱下载。
 */
export type ReleaseImagesState = "stale" | "refreshing" | "fresh" | "failed";

export interface UpdateProgress {
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
}

export interface UpdateState {
  status: UpdateStatus;
  trigger: UpdateCheckTrigger | null;
  currentVersion: string | null;
  latestVersion: string | null;
  releaseNotes: string | null;
  /** 更新亮点配图（模态窗灯箱）；契约待与 DAB 对齐，缺省空数组。 */
  releaseImages: string[];
  releaseImagesState: ReleaseImagesState;
  progress: UpdateProgress | null;
  error: string | null;
  /** 有一个新版本可以处理：应用内下载安装，或者（只提示的版本）去下载页。 */
  canDownload: boolean;
  forceUpdate: boolean;
  /**
   * 这一版怎么装。`notify` 时应用内不下载不安装，界面只给「前往下载页」，
   * 也不按强制更新锁界面（没有安装包可装）。
   */
  updateMode: UpdateMode;
  /** 「去官网下载」的地址：策略下发的站点地址，读不到时是包内常量。 */
  downloadPageUrl: string;
  /**
   * 服务端是否允许这一版在用户退出时静默安装。按版本配置：策略读不到，或策略里的
   * 最新版本号和 updater 清单对不上时为 false。
   */
  silentInstall: boolean;
  /**
   * 这台设备有没有轮到这一版的自动推送（后台下载、弹窗提示、退出时安装）。
   * 只管自动这一条路：用户手动检查和强制更新都不看它。
   */
  inRollout: boolean;
  /**
   * 宿主已经下好、等待安装的版本号；安装包在宿主那边，所有窗口共用。
   * 重新检查期间 `status` 会短暂变成 `checking`，本字段不变，「已就绪」提示以它为准。
   */
  readyVersion: string | null;
  /** 更新模态窗（非强制版本可关闭；强制版本由 forceUpdate 驱动常开）。 */
  modalOpen: boolean;
  /**
   * 调度器请求展示；若有前台任务则先挂起，任务结束后再开模态窗。
   * 用户关闭后不会自动重开，需下次检查再 requestPresent。
   */
  presentPending: boolean;
  openModal: () => void;
  closeModal: () => void;
  requestPresent: () => void;
  check: (trigger?: UpdateCheckTrigger) => Promise<UpdateStatus>;
  /** 前台流程：下载 → 安装 → 重启；安装包已就绪时只做安装和重启。失败进 `error`。 */
  downloadAndInstall: () => Promise<void>;
  /** 让宿主后台下载：期间 `status` 不变，成功进 `ready`；失败只记日志，等下次检查重试。 */
  downloadInBackground: () => Promise<void>;
  /** 让宿主安装已就绪的安装包并重启；`readyVersion` 为空时不做任何事。失败进 `error` 并清掉就绪。 */
  installAndRelaunch: () => Promise<void>;
  /** 只提示的版本：用系统浏览器打开下载页；其它情况不做任何事。 */
  openDownloadPage: () => Promise<void>;
  /** 应用内更新失败（`status` 为 `error`）后的兑底：用系统浏览器打开官网下载页，不关弹窗。 */
  openDownloadSiteAfterFailure: () => Promise<void>;
  reset: () => void;
}
