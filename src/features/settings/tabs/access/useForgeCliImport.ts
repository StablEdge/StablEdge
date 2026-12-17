/**
 * 「从 GitHub CLI / GitLab CLI 导入」的状态（Q-150 / Q-151），添加账号表单和连接向导共用：
 * 这个平台有没有可导入的工具、是否勾了「跟随 GitHub CLI 的登录」、导入中、失败提示和该给的退路。
 * 按钮长什么样由两处各自画；勾选框、错误和退路按钮用 `ForgeCliImportExtras`。
 */
import { useState } from "react";
import type { ForgePlatform } from "../../../../generated/commands";
import {
  forgeCliTool,
  importFallback,
  type ForgeCliTool,
  type ImportFallback,
} from "../../../git-actions/forgeCliImport";
import { importFromGh, importFromGlab } from "../../../git-actions/forgeOnboard";
import type { GitNotice } from "../../../git-actions/gitActionsNotice";
import { forgeTokenServer, supportsDeviceFlow } from "./forgeTokenLinks";

export interface ForgeCliImportState {
  /** 这个平台能导入的命令行工具；没有时不显示导入入口。 */
  tool: ForgeCliTool | null;
  /** 服务器地址填好了（没填好时按钮置灰）。 */
  ready: boolean;
  busy: boolean;
  error: GitNotice | null;
  /** 失败后当场给的退路；没有时只显示错误。 */
  fallback: ImportFallback | null;
  /** 高级选项「跟随 GitHub CLI 的登录」（只有 gh 有）。 */
  reference: boolean;
  setReference: (value: boolean) => void;
  run: () => Promise<void>;
  clearError: () => void;
}

export function useForgeCliImport({
  platform,
  host,
  allowInsecureHttp = false,
  onConnected,
}: {
  platform: ForgePlatform;
  host: string;
  allowInsecureHttp?: boolean;
  /** 导入成功（账号已由宿主保存）。 */
  onConnected: () => void;
}): ForgeCliImportState {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<GitNotice | null>(null);
  const [reference, setReference] = useState(false);
  const tool = forgeCliTool(platform);

  const run = async () => {
    if (!tool) return;
    setBusy(true);
    setError(null);
    const failure =
      tool === "gh"
        ? await importFromGh({ host, allowInsecureHttp, reference })
        : await importFromGlab({ host, allowInsecureHttp });
    setBusy(false);
    if (failure) setError(failure);
    else onConnected();
  };

  return {
    tool,
    ready: forgeTokenServer(host) !== null,
    busy,
    error,
    fallback: importFallback(error, supportsDeviceFlow(platform, host)),
    reference,
    setReference,
    run,
    clearError: () => setError(null),
  };
}
