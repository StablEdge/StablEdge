/**
 * HTML 脚本预览会话宿主命令的 args / result 契约（宿主 `src-tauri/src/commands/html_preview.rs`）。
 *
 * 与 `htmlAnnotationCommands.ts` 同样从 `commands.ts` 拆出，经 `interface CommandContracts extends`
 * 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface HtmlPreviewCommandContracts {
  /** 给本地 HTML 开脚本预览会话，返回 iframe 的 `url` 与预览页 `origin`。 */
  html_preview_session_open: {
    args: {
      path: P<"htmlPreviewSessionOpen">[0];
      network: P<"htmlPreviewSessionOpen">[1];
    };
    result: R<"htmlPreviewSessionOpen">;
  };
  /** 关闭会话（iframe 卸载、换联网档位时）；令牌不存在也算成功。 */
  html_preview_session_close: {
    args: { token: P<"htmlPreviewSessionClose">[0] };
    result: R<"htmlPreviewSessionClose">;
  };
}
