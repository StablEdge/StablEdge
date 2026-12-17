import { beforeEach, describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import { useCardTimeoutStore } from "../../../stores/cardTimeoutStore";
import {
  INTERVENTION_KIND,
  interventionKey,
  parseInterventionKey,
  pendingInterventionOf,
} from "./pendingIntervention";

function seg(segType: string, metadata: Record<string, unknown> = {}): ChatSegment {
  return { segType, metadata } as unknown as ChatSegment;
}

describe("pendingInterventionOf", () => {
  it("未答的提问 → question；已答或已失效不算", () => {
    expect(pendingInterventionOf([seg("ask_question")])).toEqual({
      kind: INTERVENTION_KIND.QUESTION,
    });
    expect(pendingInterventionOf([seg("ask_question", { answer: "{}" })])).toBeNull();
    expect(pendingInterventionOf([seg("ask_question", { answerExpired: true })])).toBeNull();
  });

  it("账号密码与密钥提问 → secret", () => {
    for (const inputKind of [
      "credential",
      "secret_env",
      "secret_env_delete",
      "secret_env_token_grant",
      "secret_env_remote_grant",
    ]) {
      expect(pendingInterventionOf([seg("ask_question", { questions: [{ inputKind }] })])).toEqual({
        kind: INTERVENTION_KIND.SECRET,
      });
    }
  });

  it("未决的工具审批 → permission 并带工具名；已批 / 已拒 / 过期不算", () => {
    expect(pendingInterventionOf([seg("tool_permission", { toolName: "terminal" })])).toEqual({
      kind: INTERVENTION_KIND.PERMISSION,
      toolName: "terminal",
    });
    for (const status of ["approved", "denied", "expired"]) {
      expect(
        pendingInterventionOf([seg("tool_permission", { toolName: "terminal", status })]),
      ).toBeNull();
    }
  });

  it("取最新的一张等待卡，其他段落不影响", () => {
    const segments = [
      seg("tool_permission", { toolName: "terminal" }),
      seg("assistant_final"),
      seg("ask_question"),
    ];
    expect(pendingInterventionOf(segments)?.kind).toBe(INTERVENTION_KIND.QUESTION);
    expect(pendingInterventionOf([seg("assistant_final")])).toBeNull();
    expect(pendingInterventionOf(undefined)).toBeNull();
  });

  describe("已过截止时间的确认卡", () => {
    const NOW = 1_700_000_000_000;
    const SIX_HOURS_MS = 6 * 3600 * 1000;
    const timed = (createdAt: number, toolName = "terminal") =>
      ({
        ...seg("tool_permission", { toolName, timeoutSeconds: 360 }),
        createdAt,
      }) as ChatSegment;

    beforeEach(() => {
      useCardTimeoutStore.setState({
        untimed: [],
        confirmedUntimed: [],
        releasedAt: {},
        loaded: true,
      });
    });

    it("标着 pending 但已超时不算待处理；没到期的照算", () => {
      expect(pendingInterventionOf([timed(NOW - SIX_HOURS_MS)], NOW)).toBeNull();
      expect(pendingInterventionOf([timed(NOW - 1000)], NOW)?.kind).toBe(
        INTERVENTION_KIND.PERMISSION,
      );
    });

    it("最新一张已超时时，往前找还在等的卡", () => {
      const segments = [timed(NOW - 1000, "memory"), timed(NOW - SIX_HOURS_MS)];
      expect(pendingInterventionOf(segments, NOW)).toEqual({
        kind: INTERVENTION_KIND.PERMISSION,
        toolName: "memory",
      });
    });

    it("同一份段数组：设置读到之前计入，读到后重判（结果不被缓存住）", () => {
      const segments = [timed(NOW - SIX_HOURS_MS)];
      useCardTimeoutStore.setState({ loaded: false });
      expect(pendingInterventionOf(segments, NOW)).not.toBeNull();
      useCardTimeoutStore.setState({ loaded: true });
      expect(pendingInterventionOf(segments, NOW)).toBeNull();
    });
  });

  it("序列化键可往返，空值为空串", () => {
    const permission = { kind: INTERVENTION_KIND.PERMISSION, toolName: "memory" };
    expect(parseInterventionKey(interventionKey(permission))).toEqual(permission);
    expect(parseInterventionKey(interventionKey({ kind: INTERVENTION_KIND.QUESTION }))).toEqual({
      kind: INTERVENTION_KIND.QUESTION,
    });
    expect(interventionKey(null)).toBe("");
    expect(parseInterventionKey("")).toBeNull();
  });
});
