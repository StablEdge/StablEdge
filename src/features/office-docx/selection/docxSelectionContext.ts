import { createContext, useContext } from "react";

import type { DocxWireIdOf } from "../ui/docxCopyOfficeRef";
import type { DocxSelectionController } from "./docxSelectionTypes";

export const DocxSelectionContext = createContext<DocxSelectionController | null>(null);

/** 当前 Word 编辑器的选区控制口；不在编辑器里时为 null。 */
export function useDocxSelection(): DocxSelectionController | null {
  return useContext(DocxSelectionContext);
}

export type { DocxWireIdOf };

/** 编辑器外没有翻译层：key 就是线上 id（与 copyAsOfficeRef 的默认值同口径）。 */
const identityWireId: DocxWireIdOf = (key) => key;

export const DocxWireIdContext = createContext<DocxWireIdOf>(identityWireId);

/** 段内复制（copyAsOfficeRef）用：和跨段复制同一套翻译，引用里不出现 key。 */
export function useDocxWireId(): DocxWireIdOf {
  return useContext(DocxWireIdContext);
}
