/**
 * 手机随行业务桥（docs/手机随行配对方案.md §6）窗口一侧要用的宿主命令 args / result 契约：
 * 窗口投影时推帧 `mobile_push`、回执 `mobile_ack`，宿主投影（齐5）时交投影输入 `mobile_bridge_input`。
 *
 * 与 `mobileSecretCommands.ts` 同样从 `commands.ts` 拆出控制体积，经 `interface
 * CommandContracts extends` 合并；命令名常量仍登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

import type { CommandSignatures as G } from "../generated/commands";
import type { GeneratedCommandResult } from "./commandResultTypes";

type P<K extends keyof G> = Parameters<G[K]>;
type R<K extends keyof G> = GeneratedCommandResult<G[K]>;

export interface MobileBridgeCommandContracts {
  mobile_push: {
    args: { deviceId: P<"mobilePush">[0]; kind: P<"mobilePush">[1]; body: P<"mobilePush">[2] };
    result: R<"mobilePush">;
  };
  mobile_ack: {
    args: {
      deviceId: P<"mobileAck">[0];
      frameId: P<"mobileAck">[1];
      ok: P<"mobileAck">[2];
      code: P<"mobileAck">[3];
      message: P<"mobileAck">[4];
      body: P<"mobileAck">[5];
    };
    result: R<"mobileAck">;
  };
  /** 宿主投影：整份投影输入与手机动作（窗口投影的窗口装桥时只送一份带 `release` 的）。 */
  mobile_bridge_input: {
    args: {
      seq: P<"mobileBridgeInput">[0];
      input: P<"mobileBridgeInput">[1];
      actions: P<"mobileBridgeInput">[2];
    };
    result: R<"mobileBridgeInput">;
  };
}
