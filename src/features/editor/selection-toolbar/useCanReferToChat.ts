import { useComposerTargets } from "../../chat/composerTargets";

/**
 * 现在有没有可写入的对话分屏。浮条和右键菜单据此显示「标注并引用到对话」：
 * 没有时浮条隐藏这个按钮，菜单也应隐藏或置灰。
 */
export function useCanReferToChat(): boolean {
  return useComposerTargets().length > 0;
}
