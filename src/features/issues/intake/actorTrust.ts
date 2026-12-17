/**
 * 发起人可信度（Q308）：公开仓库里没有按名字列在白名单里的人，宿主标为 `external`。
 *
 * 宿主字段 `IntakeItem.actorTrust` / `IssueRecord.actorTrust`（`#[specta(optional)]`）已在 Rust
 * 源头加上，`src/generated/commands.ts` 要等维护者跑 `codegen:commands` 才有。在那之前按可选字段
 * 读取；codegen 之后可以直接用生成的类型。
 */
import type { IntakeItem, IssueRecord } from "../../../generated/commands";

export const ACTOR_TRUST_MEMBER = "member";
export const ACTOR_TRUST_EXTERNAL = "external";
export type ActorTrust = typeof ACTOR_TRUST_MEMBER | typeof ACTOR_TRUST_EXTERNAL;

type WithActorTrust = { actorTrust?: unknown };

/** 读出可信度；字段缺失或不认识的值一律按成员处理（与宿主缺省一致）。 */
export function actorTrustOf(subject: IntakeItem | IssueRecord): ActorTrust {
  return (subject as WithActorTrust).actorTrust === ACTOR_TRUST_EXTERNAL
    ? ACTOR_TRUST_EXTERNAL
    : ACTOR_TRUST_MEMBER;
}

export function isExternalActor(subject: IntakeItem | IssueRecord): boolean {
  return actorTrustOf(subject) === ACTOR_TRUST_EXTERNAL;
}
