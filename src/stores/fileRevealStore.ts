/**
 * 文件树「定位到文件」的跨组件信号源（类 VS Code/Cursor 的 Reveal in Explorer）。
 *
 * 聊天区的文件操作卡片与文件面板互不持有 props 关联，故用一个极小的全局 store
 * 传递定位目标：发起方调用 `reveal(absPath)` 写入目标与自增 nonce，文件树各节点
 * 据此展开祖先目录并把命中文件滚动进视图、赋予选中高亮。nonce 保证连点同一文件
 * 也能重复触发（值相等时 set 引用变化）。
 */
import { create } from "zustand";

interface FileRevealState {
  /** 待定位的文件绝对路径与触发序号；null 表示无待处理定位。 */
  target: { path: string; nonce: number } | null;
  /** 请求在文件树中定位到该绝对路径（展开祖先 + 滚动高亮）。 */
  reveal: (path: string) => void;
}

export const useFileRevealStore = create<FileRevealState>()((set) => ({
  target: null,
  reveal: (path) => {
    if (!path) return;
    set({ target: { path, nonce: Date.now() } });
  },
}));
