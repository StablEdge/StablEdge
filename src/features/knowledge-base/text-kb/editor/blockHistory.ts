/**
 * 编辑器撤销 / 重做栈。连续在同一块里打字合并为一步（`group` 相同），
 * 结构性操作（回车拆块、合并、改样式、粘贴）各自成为一步。
 */
import type { BlockDocument } from "./blockTypes";
import { HISTORY_LIMIT } from "./editorConstants";

export class BlockHistory {
  private past: BlockDocument[] = [];
  private future: BlockDocument[] = [];
  private lastGroup: string | null = null;

  /** 在应用新状态之前调用，记下变更前的文档。 */
  record(previous: BlockDocument, group: string | null): void {
    this.future = [];
    if (group !== null && group === this.lastGroup) return;
    this.past.push(previous);
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.lastGroup = group;
  }

  undo(current: BlockDocument): BlockDocument | null {
    const previous = this.past.pop();
    if (!previous) return null;
    this.future.push(current);
    this.lastGroup = null;
    return previous;
  }

  redo(current: BlockDocument): BlockDocument | null {
    const next = this.future.pop();
    if (!next) return null;
    this.past.push(current);
    this.lastGroup = null;
    return next;
  }

  /** 打断合并：下一次同块输入单独成为一步（如切换了聚焦块）。 */
  breakGroup(): void {
    this.lastGroup = null;
  }

  clear(): void {
    this.past = [];
    this.future = [];
    this.lastGroup = null;
  }
}
