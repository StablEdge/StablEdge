/**
 * DOCX 渲染派生信息的跨组件信号源。
 *
 * 总页数由最内层渲染器（测量式分页）算出，而底部状态栏在 FileEditorPanel 中、与
 * 渲染主体并非父子关系，故用一个极小的全局 store 按文件路径传递「总页数」，避免跨
 * 4 层 props 透传。渲染器测量完成后写入，状态栏按当前 office 文件路径读取。
 */
import { create } from "zustand";

interface DocxViewState {
  /** 各 DOCX 文件路径对应的测量总页数。 */
  pageCountByPath: Record<string, number>;
  /** 渲染器汇报某文件的总页数（值未变则不触发更新）。 */
  setPageCount: (path: string, count: number) => void;
}

export const useDocxViewStore = create<DocxViewState>()((set) => ({
  pageCountByPath: {},
  setPageCount: (path, count) =>
    set((state) =>
      state.pageCountByPath[path] === count
        ? state
        : { pageCountByPath: { ...state.pageCountByPath, [path]: count } },
    ),
}));
