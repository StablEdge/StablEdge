/**
 * 聊天侧为「引用到对话」登记实现（入口见 `platform/composerReferenceInsert`）：
 * 写进当前该写的那个输入框（`currentComposerThreadId`），落成与粘贴同款的引用 chip。
 */
import { registerComposerReferenceInserter } from "../../platform/composerReferenceInsert";
import { insertIntoComposer } from "./composerInsert";
import { currentComposerThreadId } from "./composerTargets";

let installed = false;

/** 幂等：整个页面生命周期只登记一次。 */
export function installComposerReferenceInsert(): void {
  if (installed) return;
  installed = true;
  registerComposerReferenceInserter((reference) => {
    const threadId = currentComposerThreadId();
    return threadId ? insertIntoComposer(threadId, [reference]) : false;
  });
}
