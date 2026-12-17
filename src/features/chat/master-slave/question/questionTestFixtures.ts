import type { KnownThreadQuestion } from "./questionApi";

/** 测试用的问题：默认是主对话里用户自己记的待答问题。 */
export function makeQuestion(patch: Partial<KnownThreadQuestion> = {}): KnownThreadQuestion {
  return {
    id: "tq_1",
    master_thread_id: "m",
    no: 1,
    source_kind: "user",
    source_thread_id: "m",
    source_turn_id: "turn-assistant-1",
    source_message_id: "seg-m-3",
    source_seq_no: 3,
    source_turn_no: 2,
    source_excerpt: "原文摘录",
    source_title: "主对话",
    title: "要不要备份",
    body: "迁移前是否先 pg_dump",
    options: [],
    answer_to_thread_id: "m",
    status: "pending",
    answer_text: null,
    answer_option: null,
    answered_at_ms: null,
    delivery_attempts: 0,
    delivery_error: null,
    delivered_at_ms: null,
    delivered_segment_id: null,
    void_by: null,
    void_reason: null,
    via_card_id: null,
    card_kind: null,
    revision: 1,
    created_at_ms: 1,
    updated_at_ms: 1,
    ...patch,
  };
}

/** 测试用的卡片镜像：默认是主对话里待处理的代码执行确认卡。 */
export function makeMirror(patch: Partial<KnownThreadQuestion> = {}): KnownThreadQuestion {
  return makeQuestion({
    id: "tq_m1",
    no: -1,
    source_kind: "agent_confirm",
    card_kind: "confirm",
    title: "shell_execute",
    body: "",
    source_excerpt: "运行单元测试",
    via_card_id: "m:shell_execute:call-1",
    ...patch,
  });
}
