/**
 * 宿主投影下的手机动作队列（齐5）：TS 桥里改投影状态的几处（sync、打开 / 关闭对话、开始跟踪、
 * 手机处理掉 / 不处理的待处理项）在宿主投影时改记成 `BridgeAction`，随下一份投影输入交给宿主。
 * 窗口投影（`ts`）时什么也不记（只在装桥时由 `bridgeHost` 发一次 `release`）。
 */
import type { BridgeAction } from "../../generated/commands";
import { hostProjection } from "./projectionSource";

let pending: BridgeAction[] = [];

/** 记一个动作；窗口投影时忽略。 */
export function reportAction(action: BridgeAction): void {
  if (hostProjection()) pending.push(action);
}

export function hasPendingActions(): boolean {
  return pending.length > 0;
}

/** 取走排着的动作（随这份输入一起送）。 */
export function takeActions(): BridgeAction[] {
  const taken = pending;
  pending = [];
  return taken;
}

type NeedMark = Extract<BridgeAction, { need_id: string }>["type"];

/**
 * `resolvedByPhone` / `declinedByPhone` 用的集合：宿主投影时 `add` 改记成动作、不在本地留存
 * （本地的 flush 不再跑，留着只会越积越多）；还没送出就被 `delete`（提交失败回滚）时撤掉那条动作。
 * 窗口投影时与普通 `Set` 一样。
 */
export class ReportingSet extends Set<string> {
  private readonly mark: NeedMark;

  constructor(mark: NeedMark) {
    super();
    this.mark = mark;
  }

  override add(needId: string): this {
    if (!hostProjection()) return super.add(needId);
    pending.push({ type: this.mark, need_id: needId });
    return this;
  }

  override delete(needId: string): boolean {
    if (!hostProjection()) return super.delete(needId);
    const before = pending.length;
    const same = (a: BridgeAction) =>
      a.type === this.mark && "need_id" in a && a.need_id === needId;
    pending = pending.filter((a) => !same(a));
    return pending.length !== before;
  }
}

/**
 * 桥的 `watched`（手机打开过 / 从手机发过消息的对话）用的表：宿主投影时 `set` 改记成 `watch`
 * 动作、不在本地留存（本地的 flush 不再跑）；窗口投影时与普通 `Map` 一样。
 */
export class ReportingMap extends Map<string, string> {
  override set(conversationId: string, messagesKey: string): this {
    if (!hostProjection()) return super.set(conversationId, messagesKey);
    pending.push({ type: "watch", conversation_id: conversationId });
    return this;
  }
}

/** 测试用。 */
export function resetHostActionsForTest(): void {
  pending = [];
}
