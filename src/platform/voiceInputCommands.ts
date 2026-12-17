/**
 * 语音输入（voice_input 域）宿主命令的 args / result 契约。
 *
 * 从 `commands.ts` 拆出，经 `interface CommandContracts extends` 合并；命令名常量登记在
 * `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

export interface VoiceInputCommandContracts {
  voice_input_start: {
    args: { request: Parameters<G["voiceInputStart"]>[0] };
    result: GeneratedCommandResult<G["voiceInputStart"]>;
  };
  voice_input_stop: { result: GeneratedCommandResult<G["voiceInputStop"]> };
  voice_input_cancel: { result: GeneratedCommandResult<G["voiceInputCancel"]> };
  voice_input_activity: { result: GeneratedCommandResult<G["voiceInputActivity"]> };
  voice_asr_capability: {
    args: { refresh: Parameters<G["voiceAsrCapability"]>[0] };
    result: GeneratedCommandResult<G["voiceAsrCapability"]>;
  };
}
