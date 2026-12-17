import type { ReactNode } from "react";

import { PptxCommentsContext } from "./pptxCommentsHook";
import type { PptxCommentsController } from "./usePptxCommentsController";

/** 挂在 OfficeEditorBody 外层：功能区按钮组、画布标记层、批注栏都从这里取状态。 */
export function PptxCommentsProvider({
  value,
  children,
}: {
  value: PptxCommentsController;
  children: ReactNode;
}) {
  return <PptxCommentsContext.Provider value={value}>{children}</PptxCommentsContext.Provider>;
}
