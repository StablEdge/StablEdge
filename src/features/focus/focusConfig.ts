/**
 * 每条对话的专注设定（锁定的画面、工作要求、草稿、盯的终端 / 文件、远程投送）。
 *
 * 叶子模块：`focusStore`（状态）与 `focusRecords`（宿主读写）都用它，放在这里断开两者之间的模块循环。
 */
import type { FocusFileTarget } from "./focusFiles";
import type { FocusRegions } from "./focusRegions";
import type { FocusRemoteConfig } from "./focusRemote";
import type { FocusCandidate } from "./focusTargets";
import type { FocusTerminalRules, FocusTerminalTarget } from "./focusTerminals";

export interface FocusConfig {
  targets: FocusCandidate[];
  /** 上一次开始专注时用的工作要求。 */
  systemPrompt: string;
  /** 目标 key → 裁切与蒙版；没设的看整幅。 */
  regions?: Record<string, FocusRegions>;
  /** 没开始专注时输入框里的工作要求；不进版本库。 */
  draftPrompt?: string;
  /** 盯的应用内终端（运行时见 `focusTerminalStore`）。 */
  terminals?: FocusTerminalTarget[];
  terminalRules?: FocusTerminalRules;
  /** 盯的日志文件，触发规则同终端（运行时见 `focusFileStore`）。 */
  files?: FocusFileTarget[];
  /** 远程投送（运行时见 `focusRemoteStore`）。 */
  remote?: FocusRemoteConfig;
}
