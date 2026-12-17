/**
 * HTML 预览注释宿主命令（元素截图存成对话附件）的 args / result 契约。
 *
 * 与 `mediaCommands.ts` 同样从 `commands.ts` 拆出，经 `interface CommandContracts extends`
 * 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface HtmlAnnotationCommandContracts {
  /** 截取主窗口里注释元素那块画面（视口 CSS 像素），存进 `{threadId}/in/`。 */
  html_annotation_capture: {
    args: {
      request: P<"htmlAnnotationCapture">[0];
      scopeToken: P<"htmlAnnotationCapture">[1];
    };
    result: R<"htmlAnnotationCapture">;
  };
}
