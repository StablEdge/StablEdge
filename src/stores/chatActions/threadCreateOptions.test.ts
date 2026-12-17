import { describe, expect, expectTypeOf, it } from "vitest";
import type { ChatState } from "../chatState";
import type { CreateThreadOptions as ActionCreateThreadOptions } from "./threadCreateAction";
import { DEFAULT_THREAD_TITLE, THREAD_TITLE_MAX_LENGTH } from "./threadConstants";
import { resolveCreateThreadTitle, type CreateThreadOptions } from "./threadCreateOptions";
import type {
  GroupFocusDetail as LogGroupFocusDetail,
  ThreadSwitchReason as LogThreadSwitchReason,
} from "./threadSwitchLog";
import type { GroupFocusDetail, ThreadSwitchReason } from "./threadSwitchConstants";

describe("threadCreateOptions（从 threadCreateAction 下沉的叶子模块）", () => {
  it("标题归一与下沉前一致：去首尾空白、截到上限、空白或省略用默认标题", () => {
    expect(resolveCreateThreadTitle(undefined)).toBe(DEFAULT_THREAD_TITLE);
    expect(resolveCreateThreadTitle({})).toBe(DEFAULT_THREAD_TITLE);
    expect(resolveCreateThreadTitle({ title: "   " })).toBe(DEFAULT_THREAD_TITLE);
    expect(resolveCreateThreadTitle({ title: "  插件笔记  ", activate: false })).toBe("插件笔记");
    const long = resolveCreateThreadTitle({ title: "长".repeat(THREAD_TITLE_MAX_LENGTH + 20) });
    expect(long).toHaveLength(THREAD_TITLE_MAX_LENGTH);
  });

  it("原路径 threadCreateAction 导出的选项类型与叶子模块是同一个", () => {
    expectTypeOf<ActionCreateThreadOptions>().toEqualTypeOf<CreateThreadOptions>();
  });

  it("ChatState 的签名改从叶子模块取类型后不变", () => {
    expectTypeOf<Parameters<ChatState["createThread"]>[2]>().toEqualTypeOf<
      CreateThreadOptions | undefined
    >();
    expectTypeOf<Parameters<ChatState["switchThread"]>[1]>().toEqualTypeOf<
      ThreadSwitchReason | undefined
    >();
    expectTypeOf<Parameters<ChatState["focusChatGroup"]>[2]>().toEqualTypeOf<
      GroupFocusDetail | undefined
    >();
    // threadSwitchLog 的 re-export 与 threadSwitchConstants 是同一类型，换来源不改语义。
    expectTypeOf<LogThreadSwitchReason>().toEqualTypeOf<ThreadSwitchReason>();
    expectTypeOf<LogGroupFocusDetail>().toEqualTypeOf<GroupFocusDetail>();
  });
});
