/** 导出测试用的段构造器与假翻译函数（只被测试引用）。 */
import type { ChatSegment, SegmentType } from "../../../entities/chat/types";
import type { ExportT } from "./constants";

let seq = 0;

export function resetSeq(): void {
  seq = 0;
}

export function seg(
  segType: SegmentType,
  content: string,
  extra: Partial<ChatSegment> = {},
): ChatSegment {
  seq += 1;
  return {
    id: `s${seq}`,
    threadId: "t1",
    turnId: extra.turnId ?? `turn-${seq}`,
    seqNo: seq,
    createdAt: seq,
    role: segType === "user" ? "user" : segType === "summary" ? "summary" : "assistant",
    segType,
    content,
    ...extra,
  };
}

/** 假翻译：键名 + 插值参数，断言里能直接看出用了哪条文案。 */
export const fakeT: ExportT = (key, options) =>
  options ? `${key}${JSON.stringify(options)}` : key;
