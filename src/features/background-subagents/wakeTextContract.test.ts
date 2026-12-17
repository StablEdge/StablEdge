/**
 * 唤醒正文的跨端契约：同一份英文（sidecar 现行格式）与中文（旧落库数据）样本，前端解析器、
 * 系统轮投影、问题导航来源都要解析出同一组名称 / 标题 / 状态 / 用时 / worker_id。
 * 宿主侧的同名断言在 `src-tauri/src/commands/storage/thread_user_source_tests.rs`。
 */
import { describe, expect, it } from "vitest";
import { firstWakeWorkerId, isSubagentWakeText, parseSubagentWake } from "./subagentWakeText";
import { WAKE_CONTRACT_CASES } from "./wakeTextTestFixtures";
import { isSystemTurn, SYSTEM_TURN_SOURCE, systemTurnView } from "../chat/system-turn/systemTurn";
import { QUESTION_SOURCE, sourceFromText } from "../chat/question-nav/questionSource";

describe("唤醒正文跨端契约", () => {
  it.each(WAKE_CONTRACT_CASES)("$label：解析器取出名称、标题、状态、用时、worker_id", (sample) => {
    expect(isSubagentWakeText(sample.text)).toBe(true);
    expect(parseSubagentWake(sample.text)[0]).toMatchObject({
      name: sample.name,
      title: sample.title,
      status: sample.status,
      elapsed: sample.elapsed,
    });
    expect(firstWakeWorkerId(sample.text)).toBe(sample.workerId);
  });

  it.each(WAKE_CONTRACT_CASES)("$label：没有 systemOrigin 也按系统轮画，来源是子代理", (sample) => {
    const turn = { role: "user" as const, userText: sample.text };
    expect(isSystemTurn(turn)).toBe(true);
    const view = systemTurnView(turn);
    expect(view.source).toBe(SYSTEM_TURN_SOURCE.SUBAGENT);
    expect(view.names[0]).toBe(sample.name);
  });

  it.each(WAKE_CONTRACT_CASES)("$label：问题导航来源带 worker 名、标题与 id", (sample) => {
    expect(sourceFromText(sample.text, undefined)).toEqual({
      source: QUESTION_SOURCE.SUBAGENT,
      workerId: sample.workerId,
      workerName: sample.name,
      workerTitle: sample.title,
    });
  });
});
