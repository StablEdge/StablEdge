import { createContext, useContext } from "react";

import type { PptxCommentsController } from "./usePptxCommentsController";

/** Provider 在 pptxCommentsContext.tsx；上下文对象和读取钩子放这里，组件文件只导出组件。 */
export const PptxCommentsContext = createContext<PptxCommentsController | null>(null);

/** 没有 Provider（如预览、测试里单独渲染画布）时返回 null，各组件什么都不画。 */
export function usePptxComments(): PptxCommentsController | null {
  return useContext(PptxCommentsContext);
}
