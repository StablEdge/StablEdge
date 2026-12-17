import { useMemo, useSyncExternalStore } from "react";

import {
  isPptxHistoryBusy,
  pushPptxWriteHistory,
  runPptxExclusive,
  subscribePptxHistory,
} from "../history/pptxHistoryStore";
import type { PptxCommentHistoryPort } from "./usePptxCommentActions";

/**
 * 把 PPT 撤销栈（pptx/history）接成批注写入的 history 端口：写入与撤销 / 重做共用同一把文件锁，
 * 写完按已翻译的操作名入栈；撤销 / 重做写盘期间 busy 为 true。
 */
export function usePptxCommentHistory(path: string): PptxCommentHistoryPort {
  const busy = useSyncExternalStore(subscribePptxHistory, () => isPptxHistoryBusy(path));
  return useMemo<PptxCommentHistoryPort>(
    () => ({
      exclusive: <T>(task: () => Promise<T>) => runPptxExclusive(path, task),
      push: (entry) => pushPptxWriteHistory(path, entry),
      busy,
    }),
    [path, busy],
  );
}
