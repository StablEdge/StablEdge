import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  INBOX_AGENT_LABEL_MAX_CHARS,
  INBOX_CHANGED_EVENT,
  SOURCE_KIND,
  SPEAKER_KIND,
  buildThreadKey,
  isInboxChangedPayload,
  isInboxThreadKey,
  isSourceKind,
  normalizeAgentLabel,
  parseInboxChangedPayload,
  parseSourceKind,
  parseThreadKey,
  toSpeaker,
} from ".";

const alice = { user_uuid: "u-alice", display_name: "Alice", avatar_url: null };

describe("SourceKind", () => {
  it("keeps known values", () => {
    for (const v of Object.values(SOURCE_KIND)) expect(parseSourceKind(v)).toBe(v);
  });

  it("degrades unknown values to unknown without throwing", () => {
    for (const raw of ["issue", "SHARE", "", " share", 1, null, undefined, {}, ["share"]]) {
      expect(parseSourceKind(raw)).toBe(SOURCE_KIND.UNKNOWN);
    }
    expect(isSourceKind("issue")).toBe(false);
  });
});

describe("thread_key", () => {
  it("builds <source_kind>:<conversation_id> and trims id", () => {
    expect(buildThreadKey(SOURCE_KIND.SHARE, "  s-1 ")).toBe("share:s-1");
    expect(buildThreadKey(SOURCE_KIND.IM, "c-9")).toBe("im:c-9");
  });

  it("rejects empty or non-string ids", () => {
    expect(buildThreadKey(SOURCE_KIND.SHARE, "")).toBeNull();
    expect(buildThreadKey(SOURCE_KIND.SHARE, "   ")).toBeNull();
    expect(buildThreadKey(SOURCE_KIND.SHARE, 42)).toBeNull();
    expect(buildThreadKey(SOURCE_KIND.SHARE, null)).toBeNull();
  });

  it("round-trips and allows separator inside conversation id", () => {
    const key = buildThreadKey(SOURCE_KIND.OA, "a:b:c");
    expect(parseThreadKey(key)).toEqual({ source_kind: SOURCE_KIND.OA, conversation_id: "a:b:c" });
  });

  it("degrades unknown source on parse, rejects malformed keys", () => {
    expect(parseThreadKey("future:x")).toEqual({
      source_kind: SOURCE_KIND.UNKNOWN,
      conversation_id: "x",
    });
    for (const raw of ["share", ":x", "share:", "share:  ", 7, null]) {
      expect(parseThreadKey(raw)).toBeNull();
    }
  });

  it("isInboxThreadKey only accepts canonical keys", () => {
    expect(isInboxThreadKey("share:s-1")).toBe(true);
    expect(isInboxThreadKey("share: s-1")).toBe(false);
    expect(isInboxThreadKey("future:x")).toBe(false);
  });
});

describe("Speaker", () => {
  it("maps user author to self when it is me", () => {
    expect(toSpeaker({ person: alice, is_agent: false, self_user_uuid: "u-alice" })).toEqual({
      kind: SPEAKER_KIND.SELF,
      person: alice,
    });
  });

  it("maps user author to colleague otherwise (including unknown self)", () => {
    expect(toSpeaker({ person: alice, is_agent: false, self_user_uuid: "u-bob" }).kind).toBe(
      SPEAKER_KIND.COLLEAGUE,
    );
    expect(toSpeaker({ person: alice, is_agent: false, self_user_uuid: null }).kind).toBe(
      SPEAKER_KIND.COLLEAGUE,
    );
  });

  it("maps agent author with label and owner signature", () => {
    const s = toSpeaker({
      person: alice,
      is_agent: true,
      agent_label: "  助理  ",
      self_user_uuid: "u-bob",
    });
    expect(s).toEqual({
      kind: SPEAKER_KIND.AGENT,
      owner: alice,
      owner_is_self: false,
      label: "助理",
      signature_name: "Alice",
    });
  });

  it("falls back when agent_label is missing / blank / wrong type, still signs with owner", () => {
    for (const label of [undefined, null, "", "   ", 3]) {
      const s = toSpeaker({
        person: alice,
        is_agent: true,
        agent_label: label,
        self_user_uuid: "u-alice",
      });
      expect(s).toMatchObject({ kind: SPEAKER_KIND.AGENT, label: null, owner_is_self: true });
      expect(s.kind === SPEAKER_KIND.AGENT && s.signature_name).toBe("Alice");
    }
  });

  it("truncates long agent_label", () => {
    const long = "字".repeat(INBOX_AGENT_LABEL_MAX_CHARS + 5);
    expect(Array.from(normalizeAgentLabel(long) ?? "")).toHaveLength(INBOX_AGENT_LABEL_MAX_CHARS);
  });
});

describe("inbox:changed payload", () => {
  it("event name constant", () => {
    expect(INBOX_CHANGED_EVENT).toBe("inbox:changed");
  });

  it("accepts a well-formed payload", () => {
    const raw = { source_kind: "share", thread_key: "share:s-1" };
    expect(isInboxChangedPayload(raw)).toBe(true);
    expect(parseInboxChangedPayload(raw)).toEqual(raw);
  });

  it("degrades unknown source_kind in parse but strict guard rejects it", () => {
    const raw = { source_kind: "future", thread_key: "share:s-1" };
    expect(parseInboxChangedPayload(raw)).toEqual({
      source_kind: SOURCE_KIND.UNKNOWN,
      thread_key: "share:s-1",
    });
    expect(isInboxChangedPayload(raw)).toBe(false);
  });

  it("rejects bad shapes", () => {
    for (const raw of [
      null,
      "x",
      [],
      {},
      { source_kind: "share" },
      { thread_key: 1 },
      { thread_key: "bad" },
    ]) {
      expect(parseInboxChangedPayload(raw)).toBeNull();
      expect(isInboxChangedPayload(raw)).toBe(false);
    }
  });
});

describe("inbox/core dependency direction", () => {
  it("does not import colleague-share or adapters", () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const offenders = readdirSync(dir)
      .filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts"))
      .filter((f) =>
        /from\s+["'][^"']*(colleague-share|adapters)/.test(readFileSync(join(dir, f), "utf8")),
      );
    expect(offenders).toEqual([]);
  });
});
