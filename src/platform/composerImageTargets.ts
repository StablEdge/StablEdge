/**
 * 输入框图片 chip 的原位替换登记：查看器打开输入框里的图片、编辑后点「确定修改」，
 * 要把那个 chip 换成改好的图。chip 在哪个输入框、该写进哪个对话的附件目录，只有挂输入框的
 * 地方知道，所以每个输入框登记一个目标，查看器按 chip id 找。和 `chatDropTargets` 一样放在
 * platform，查看器（features/media）和输入框（components/Chat）不必互相引用。
 */

export interface ComposerImageReplacement {
  path: string;
  name: string;
  size: number;
  /** 新缩略图；object URL 由输入框的附件状态负责回收。 */
  thumbnailUrl: string;
}

export interface ComposerImageTarget {
  /** 输入框所在对话；新对话草稿为 null。 */
  threadId: () => string | null;
  /** 这个 chip 是否还在本输入框里。 */
  owns: (chipId: string) => boolean;
  /** 原位替换：chip 的位置和 id 不变，换路径、文件名和缩略图。 */
  replace: (chipId: string, next: ComposerImageReplacement) => void;
}

const targets = new Set<ComposerImageTarget>();

/** 登记一个输入框；返回注销函数。 */
export function registerComposerImageTarget(target: ComposerImageTarget): () => void {
  targets.add(target);
  return () => {
    targets.delete(target);
  };
}

/** chip 所在的输入框；chip 已被删掉或输入框已卸载时返回 null。 */
export function composerImageTargetOf(chipId: string): ComposerImageTarget | null {
  for (const target of targets) {
    if (target.owns(chipId)) return target;
  }
  return null;
}
