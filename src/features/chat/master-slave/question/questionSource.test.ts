import { beforeAll, describe, expect, it } from "vitest";
import i18next from "i18next";
import { initI18n } from "../../../../i18n";
import { makeQuestion } from "./questionTestFixtures";
import { formatQuestionSource, QUESTION_SOURCE_I18N, questionSourceLabel } from "./questionSource";
import { pendingSourceTitles } from "./pendingStrip";

const titleOf = (id: string) => (id === "s1" ? "珠峰地图" : "");
const t = (key: string, params?: Record<string, string>) => i18next.t(`chat:${key}`, params);
const label = (patch: Parameters<typeof makeQuestion>[0]) =>
  formatQuestionSource(questionSourceLabel(makeQuestion(patch), "m", titleOf), t);

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("questionSourceLabel", () => {
  it("主对话 Agent 在本对话提的标「本对话」，用户记的维持原样", () => {
    expect(label({ source_kind: "master_agent", source_thread_id: "m" })).toBe("本对话");
    expect(label({ source_kind: "user", source_thread_id: "m" })).toBe("你记下的");
  });

  it("从对话 Agent 提的显示从对话标题，取不到时退回来源文案", () => {
    expect(label({ source_kind: "slave_agent", source_thread_id: "s1", source_title: null })).toBe(
      "珠峰地图",
    );
    expect(label({ source_kind: "slave_agent", source_thread_id: "s9", source_title: null })).toBe(
      t(QUESTION_SOURCE_I18N.SLAVE),
    );
  });

  it("提问卡：本对话 · 提问卡 / <标题> · 提问卡", () => {
    expect(label({ source_kind: "agent_card", source_thread_id: "m" })).toBe("本对话 · 提问卡");
    expect(label({ source_kind: "agent_card", source_thread_id: "s1", source_title: "珠峰" })).toBe(
      "珠峰 · 提问卡",
    );
  });

  it("确认卡：本对话 · 确认卡 / <标题> · 确认卡", () => {
    expect(label({ source_kind: "agent_confirm", source_thread_id: "m" })).toBe("本对话 · 确认卡");
    expect(
      label({ source_kind: "agent_confirm", source_thread_id: "s1", source_title: "珠峰" }),
    ).toBe("珠峰 · 确认卡");
  });
});

describe("pendingSourceTitles 计入主对话自己的问题", () => {
  it("本对话 Agent / 提问卡的待答问题记作「本对话」，用户自己记的不算", () => {
    const questions = [
      makeQuestion({ id: "a", source_kind: "user", source_thread_id: "m" }),
      makeQuestion({ id: "b", source_kind: "master_agent", source_thread_id: "m" }),
      makeQuestion({ id: "c", source_kind: "agent_card", source_thread_id: "m" }),
      makeQuestion({
        id: "d",
        source_kind: "slave_agent",
        source_thread_id: "s1",
        source_title: null,
      }),
    ];
    expect(pendingSourceTitles(questions, "m", titleOf, 3, "本对话")).toEqual({
      titles: ["本对话", "珠峰地图"],
      overflow: 0,
    });
    expect(pendingSourceTitles(questions, "m", titleOf).titles).toEqual(["珠峰地图"]);
  });
});
