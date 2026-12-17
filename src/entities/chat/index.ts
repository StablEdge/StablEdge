/**
 * Chat 域 entities barrel。
 *
 * 仅承接领域类型（DTO / 渲染数据形状）。命令字典、事件常量、错误码等
 * 仍以 `src/platform/*` 与 `src/generated/*` 为真源，不在 entities 复制一份。
 */
export type * from "./types";
