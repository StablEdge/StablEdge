/**
 * 生成命令返回体的类型提取工具，供 `commands.ts` 与按域拆出的契约文件
 * （如 `gitForgeCommands.ts`）共用；单独成文件以免契约文件反向 import
 * `commands.ts` 形成循环依赖。
 */

/**
 * 从生成命令的 `Promise<Result<T, SerializableError>>` 返回体中提取 `Ok`
 * 分支的 `data` 类型。
 *
 * **为什么要显式再 `extends infer R`**：生成物 `Result<T, E>` 是
 * `{ status: "ok"; data: T } | { status: "error"; error: E }`
 * 的 discriminated union。如果直接写 `Awaited<ReturnType<T>> extends
 * { status: "ok"; data: infer Data } ? Data : never`，TypeScript 会**把
 * union 作为整体**与模板比较——`{ status: "error"; error: E }` 不 extend
 * 模板，整体判定为 `never`。必须通过额外的 `R extends` naked 条件触发
 * distributive conditional，对 union 每个成员分别匹配，最后 `T | never` =
 * `T`。Phase 1 `auth` 域的消费点恰好都 `await invokeCmd(...)` 不读字段
 * 或只做早退判断，`never` 不会被读出结构体字段，typecheck 侥幸通过；
 * Phase 2a 引入的 `configStore.ts` 消费点要读 `UserConfigResponse` /
 * `StorageOverview` / `MigrateResult` 字段，必须修正 distribute。
 */
export type GeneratedCommandSuccess<T extends (...args: never[]) => Promise<unknown>> =
  Awaited<ReturnType<T>> extends infer R
    ? R extends { status: "ok"; data: infer Data }
      ? Data
      : never
    : never;

/**
 * 把 tauri-specta 对 `CommandResult<()>` 导出的 `null` 数据回映射成前端
 * 语义里的 `void`。
 *
 * 背景：Rust 侧 `CommandResult<()>` → specta 生成 `Result<null, ...>`，
 * `GeneratedCommandSuccess` 提取后拿到的是 `null` 字面量类型。手写契约
 * 在 P1-5 落地前一律把"无返回值"命令登记为 `result: void`，消费点常见
 * 形态 `await invokeCmd(CMD.XX);` 不接返回值——如果直接下放 `null`，
 * 调用方如 `const r: void = await invokeCmd(...)` 会编译期报错，属
 * **wire 语义未变、TS 语义外溢**的风险。
 *
 * 本类型把 `null` 压回 `void`：wire shape 严格由生成物控（仍然是
 * `Result<null, ...>`，运行期 `.data === null`），TS 层面前端消费点
 * 看到的仍是 `Promise<void>`，与 P1-5 Phase 2a 前完全一致。
 *
 * **必须走 `[Data] extends [null]` 元组包裹**，原因同 `GeneratedCommandSuccess`
 * 注释：`null extends null ? void : ...` 在 `Data = never` 的退化情况下
 * 会因为 `never extends X` 恒真而把真实值误判成 `void`。包成元组后
 * `[never] extends [null]` 为 `false`，保留原类型；正常的 `[null]
 * extends [null]` 为 `true`，走 `void` 分支。
 */
export type GeneratedCommandResult<T extends (...args: never[]) => Promise<unknown>> = [
  GeneratedCommandSuccess<T>,
] extends [null]
  ? void
  : GeneratedCommandSuccess<T>;
