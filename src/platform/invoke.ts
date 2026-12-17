/**
 * 统一的 Tauri `invoke` 封装。
 *
 * 对应 `docs/工程化落地标准.md`：
 * - §2.3：Tauri command 错误返回 `Result<T, SerializableError>`（`{ code, message, retryable }`），
 *   本文件负责把宿主抛出的这种形状解析成前端 typed error，组件/调用方拿到的是 `CommandError`，
 *   不再需要各处 `try/catch` + 字符串 `indexOf` 来猜错误语义。
 * - §7.4：禁止前端组件内直接 `import { invoke } from '@tauri-apps/api/core'`，
 *   一律经 `src/platform/invoke.ts` 收敛；此文件是"目标收敛点"。
 *
 * 迁移策略（P1-1 期）：本封装先行落位；存量 28 个直接 `invoke(...)` 调用点按域逐步切换，
 * 在 P1-1b / P6 前端结构收敛中承接，不在本切片一次性替换。
 */
import { invoke, isTauri, type InvokeArgs } from "@tauri-apps/api/core";
import type { SerializableError as GeneratedSerializableError } from "../generated/commands";
import { IS_ME_BUILD } from "./buildFlavor";
import type { CommandContracts, ContractArgs, ContractResult } from "./commands";
import { ERROR_CODE } from "./errorCodes";
import { ME_COMMAND_STRIPPED, ME_STRIPPED_COMMANDS } from "./meStrippedCommands";
import type { ErrorCode } from "./errorCodes";

/** 命令参数里的回调通道（宿主经 `tauri::ipc::Channel` 推送）；插件窗口订阅宿主事件用。 */
export { Channel } from "@tauri-apps/api/core";

/**
 * 宿主侧 `SerializableError` 的前端映射。
 *
 * 字段语义与 Rust 侧 `src-tauri/src/commands/error.rs` 的 `SerializableError` 一一对应。
 * 由 P1-5 类型真相源落地后，本类型应改为从生成产物导入，而非手抄。
 */
export type SerializableErrorShape = Omit<GeneratedSerializableError, "details"> & {
  details?: GeneratedSerializableError["details"];
};

/** 浏览器测试/dev 与 Tauri webview 的统一运行期判定入口。 */
export function isTauriRuntime(): boolean {
  return isTauri();
}

/**
 * Tauri command 非零返回的前端错误类型。
 *
 * 调用方只需捕获这一个类，不再 `instanceof Error`/字符串嗅探。
 */
export class CommandError extends Error implements SerializableErrorShape {
  readonly code: ErrorCode | (string & {});
  readonly retryable: boolean;
  readonly details?: GeneratedSerializableError["details"];
  /** 原始 invoke 抛出的异常体，便于日志上下文。 */
  readonly cause: unknown;

  constructor(shape: SerializableErrorShape, cause: unknown = undefined) {
    super(`[${shape.code}] ${shape.message}`);
    this.name = "CommandError";
    this.code = shape.code;
    this.message = shape.message;
    this.retryable = shape.retryable;
    this.details = shape.details;
    this.cause = cause;
  }

  /** 快速判断某个 unknown 值是否已经是 `CommandError` 实例。 */
  static is(err: unknown): err is CommandError {
    return err instanceof CommandError;
  }
}

export function isSerializableError(value: unknown): value is SerializableErrorShape {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.code === "string" && typeof v.message === "string" && typeof v.retryable === "boolean"
  );
}

/**
 * 调用 Tauri command 并把错误归一成 `CommandError`。
 *
 * - 宿主返回 `Ok(T)` → 本函数返回 `T`。
 * - 宿主返回 `Err(SerializableError)` → 抛出 `CommandError`，字段与 `code/message/retryable` 一致。
 * - 宿主抛出非结构化错误（旧 `Result<T, String>` 命令、panic、transport 失败等）→
 *   归一到
 *   `{ code: ERROR_CODE.INTERNAL_LEGACY_STRING_ERROR | ERROR_CODE.INTERNAL_UNKNOWN, retryable: false }`，
 *   保留原值在 `cause` 供日志追踪。
 *
 * 命名：与 Rust 侧 `#[tauri::command]` 函数名 / `generate_handler!` 注册名严格一致，
 * 推荐形式为 `<domain>_<action>`（§2.3）。
 *
 * StablEdge Me 里宿主没注册的命令（`meStrippedCommands.ts`）不发 IPC，直接抛 `ME_COMMAND_STRIPPED`。
 */
export async function invokeCommand<T>(cmd: string, args?: InvokeArgs): Promise<T> {
  if (IS_ME_BUILD && ME_STRIPPED_COMMANDS.has(cmd)) {
    throw new CommandError({
      code: ME_COMMAND_STRIPPED,
      message: `${cmd} is not available in this build`,
      retryable: false,
    });
  }
  try {
    return await invoke<T>(cmd, args);
  } catch (raw) {
    if (isSerializableError(raw)) {
      throw new CommandError(raw, raw);
    }
    if (typeof raw === "string") {
      throw new CommandError(
        {
          code: ERROR_CODE.INTERNAL_LEGACY_STRING_ERROR,
          message: raw,
          retryable: false,
        },
        raw,
      );
    }
    throw new CommandError(
      {
        code: ERROR_CODE.INTERNAL_UNKNOWN,
        message: raw instanceof Error ? raw.message : String(raw),
        retryable: false,
      },
      raw,
    );
  }
}

/**
 * 基于 `CommandContracts` 登记的**强类型** command 调用入口。
 *
 * 与 `invokeCommand<T>` 的区别：
 * - `invokeCommand<T>(cmd, args)` 的 `T` 与 `args` 对 `cmd` **无约束**，易手填错。
 * - `invokeCmd(cmd)` / `invokeCmd(cmd, args)` 的返回类型和参数形状**完全由 `cmd` 决定**，
 *   漏传参数 / 参数字段名错写 / 返回类型手填错，都会在编译期报错。
 *
 * 签名形态由 `CommandContracts[K]` 决定：
 * - 登记里**没有 `args` 字段** → `invokeCmd(cmd)`（禁止传第二参）。
 * - 登记里**有 `args: A`** → `invokeCmd(cmd, args)`（必须传第二参，且 `args` 严格等于 `A`）。
 *
 * 运行期行为与 `invokeCommand` 完全一致（归一错误、`CommandError` 抛出）。
 *
 * **选型**：未登记的命令请继续用 `invokeCommand<T>`；本函数**不是强制门禁**，
 * 是 P1-5 codegen 落地前的机会主义强类型层。详见 `src/platform/commands.ts`
 * 对 `CommandContracts` 的说明。
 *
 * @example
 * ```ts
 * const port = await invokeCmd(CMD.AUTH_GET_GATEWAY_PORT); // Promise<number>
 * await invokeCmd(CMD.THREAD_FOCUS_OWNER_WINDOW, { threadId }); // 必须传 threadId
 * // @ts-expect-error: args 缺失
 * await invokeCmd(CMD.THREAD_FOCUS_OWNER_WINDOW);
 * // @ts-expect-error: auth_get_device_id 不接受参数
 * await invokeCmd(CMD.AUTH_GET_DEVICE_ID, {});
 * ```
 */
export function invokeCmd<K extends keyof CommandContracts>(
  ...callArgs: ContractArgs<K> extends undefined ? [cmd: K] : [cmd: K, args: ContractArgs<K>]
): Promise<ContractResult<K>> {
  const [cmd, cmdArgs] = callArgs as [K, InvokeArgs | undefined];
  return invokeCommand<ContractResult<K>>(cmd, cmdArgs);
}

/**
 * 类型收窄守卫：`err` 是 `CommandError` 且 `code` 等于目标值。
 *
 * 用途：业务侧差异化错误处理。不替代 `CommandError.is`（后者只判类），
 * 本工具在已判类基础上进一步窄化到具体 code。
 */
export function isErrorCode<K extends ErrorCode>(
  err: unknown,
  code: K,
): err is CommandError & { code: K } {
  return CommandError.is(err) && err.code === code;
}
