/**
 * 「引用到对话」的跨层入口：编辑器（Word / PPT）只调用这里，把结构化引用插进当前对话的输入框；
 * 插进哪个输入框、怎么落成 chip 由聊天侧在启动时注册（`features/chat/composerReferenceInsert`）。
 * 这样编辑器不必反向依赖聊天组件或 chatStore。
 */
import type { OfficeReference } from "../entities/chat";

/** 能插进输入框的引用；与聊天侧 `ComposerPart` 的同名分支同形。 */
export type ComposerReferenceInsert = { kind: "officeRef"; ref: OfficeReference };

/** 插入成功返回 true；没有可写的输入框返回 false。 */
export type ComposerReferenceInserter = (reference: ComposerReferenceInsert) => boolean;

let inserter: ComposerReferenceInserter | null = null;

/** 聊天侧登记实现；返回注销函数（只注销自己登记的那一个）。 */
export function registerComposerReferenceInserter(next: ComposerReferenceInserter): () => void {
  inserter = next;
  return () => {
    if (inserter === next) inserter = null;
  };
}

/** 插进当前对话的输入框；聊天侧还没登记（或没有输入框）时返回 false，调用方自己退路。 */
export function insertReferenceIntoComposer(reference: ComposerReferenceInsert): boolean {
  return inserter ? inserter(reference) : false;
}
