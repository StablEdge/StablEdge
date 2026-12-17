/**
 * 二维码画图宿主命令的 args / result 契约。
 *
 * 与 `mediaCommands.ts` 同样从 `commands.ts` 拆出，经 `interface CommandContracts extends`
 * 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

export interface QrCodeCommandContracts {
  /** 文本 → 可内联的二维码 SVG（深色 currentColor、浅色透明），配白纸纸面显示。 */
  qr_code_render_svg: {
    args: { content: Parameters<G["qrCodeRenderSvg"]>[0] };
    result: GeneratedCommandResult<G["qrCodeRenderSvg"]>;
  };
}
