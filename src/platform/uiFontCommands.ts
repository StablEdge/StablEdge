/**
 * 自定义界面字体（导入字体文件 / 读取已导入字体）的命令 args / result 契约。
 *
 * 与 `threadLinkCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface UiFontCommandContracts {
  ui_font_import: {
    args: { sourcePaths: P<"uiFontImport">[0]; scopeToken: P<"uiFontImport">[1] };
    result: R<"uiFontImport">;
  };
  ui_font_load: { result: R<"uiFontLoad"> };
}
