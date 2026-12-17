import { describe, expect, it } from "vitest";
import type { RenderTurn } from "../../stores/chatStore";
import { groupTurnsIntoRounds } from "../../stores/historyWindow";
import {
  findModelSwitches,
  precedingModelByQuestion,
  precedingModelByRound,
  questionModelSwitches,
} from "./modelSwitch";

function user(turnId: string): RenderTurn {
  return { turnId, role: "user", createdAt: 0, endedAt: 0, parts: [], toolCalls: [] };
}

function assistant(turnId: string, modelKey?: string): RenderTurn {
  return {
    turnId,
    role: "assistant",
    createdAt: 0,
    endedAt: 0,
    modelKey,
    parts: [],
    toolCalls: [],
  };
}

describe("model switch dividers", () => {
  it("marks the user message that started using a new model", () => {
    const turns = [user("u1"), assistant("a1", "gpt"), user("u2"), assistant("a2", "claude")];
    const rounds = groupTurnsIntoRounds(turns);
    const preceding = precedingModelByRound(rounds);

    expect(findModelSwitches(rounds[0].turns, preceding.get(rounds[0].id) ?? "")).toEqual([]);
    expect(findModelSwitches(rounds[1].turns, preceding.get(rounds[1].id) ?? "")).toEqual([
      { beforeTurnId: "u2", from: "gpt", to: "claude" },
    ]);
  });

  it("marks a mid-round switch before the assistant turn itself", () => {
    const turns = [user("u1"), assistant("a1", "gpt"), assistant("a2", "claude")];

    expect(findModelSwitches(turns, "")).toEqual([
      { beforeTurnId: "a2", from: "gpt", to: "claude" },
    ]);
  });

  it("ignores turns without a recorded model and keeps comparing with the last known one", () => {
    const turns = [
      user("u1"),
      assistant("a1", "gpt"),
      user("u2"),
      assistant("a2"),
      user("u3"),
      assistant("a3", "gpt"),
    ];
    const rounds = groupTurnsIntoRounds(turns);
    const preceding = precedingModelByRound(rounds);

    for (const round of rounds) {
      expect(findModelSwitches(round.turns, preceding.get(round.id) ?? "")).toEqual([]);
    }
  });

  it("falls back to the thread-wide question index for the first loaded round", () => {
    const questions = [
      { turnId: "u1", content: "", modelKey: "gpt" },
      { turnId: "u2", content: "", modelKey: "claude" },
    ];
    const rounds = groupTurnsIntoRounds([user("u2"), assistant("a2", "claude")]);
    const preceding = precedingModelByRound(rounds, precedingModelByQuestion(questions));

    expect(findModelSwitches(rounds[0].turns, preceding.get("u2") ?? "")).toEqual([
      { beforeTurnId: "u2", from: "gpt", to: "claude" },
    ]);
  });

  it("lists navigation switches only where the recorded model changes", () => {
    const switches = questionModelSwitches([
      { turnId: "u1", content: "", modelKey: "gpt" },
      { turnId: "u2", content: "" },
      { turnId: "u3", content: "", modelKey: "gpt" },
      { turnId: "u4", content: "", modelKey: "claude" },
    ]);

    expect([...switches.keys()]).toEqual(["u4"]);
    expect(switches.get("u4")).toMatchObject({ from: "gpt", to: "claude" });
  });
});
