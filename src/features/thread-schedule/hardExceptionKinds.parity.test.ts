/**
 * 硬例外 kind 跨端一致：前端 `HARD_EXCEPTION_KIND` 与 sidecar `schedule_card.HARD_EXCEPTIONS`（确认卡
 * 预告的闭集）逐项相同，且后者包含 `unattended_policy.UNATTENDED_HARD_EXCEPTION_KINDS`（会产生
 * `UNATTENDED_HARD_EXCEPTION_BLOCKED` 回执、进 `attention_reason` 的那几种）。每个 kind 在 zh-CN / en-US
 * 都有文案，确认卡与任务中心共用这一套 key。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { HARD_EXCEPTION_KIND } from "./constants";
import {
  HARD_EXCEPTION_OTHER_KEY,
  hardExceptionKey,
  isKnownHardExceptionKind,
} from "./hardExceptionText";

const PY_SCHEDULE_CARD = "python/app/tools/schedule_card.py";
const PY_UNATTENDED_POLICY = "python/app/agent/services/unattended_policy.py";
const EDITED_LOCALES = ["zh-CN", "en-US"] as const;

function read(path: string): string {
  return readFileSync(resolve(path), "utf8");
}

/** 两个 Python 文件里 `HARD_EXCEPTION_X = "..."` 的名字 → 值。 */
function pythonKindConstants(): Map<string, string> {
  const source = `${read(PY_SCHEDULE_CARD)}\n${read(PY_UNATTENDED_POLICY)}`;
  const pairs = [...source.matchAll(/^(HARD_EXCEPTION_\w+) = "([^"]+)"$/gm)];
  return new Map(pairs.map((m) => [m[1], m[2]]));
}

function resolveNames(names: readonly string[]): string[] {
  const constants = pythonKindConstants();
  return names.map((name) => {
    const value = constants.get(name);
    if (value === undefined) throw new Error(`${name} 未在 sidecar 里定义`);
    return value;
  });
}

function scheduleCardKinds(): string[] {
  const match = read(PY_SCHEDULE_CARD).match(
    /^HARD_EXCEPTIONS: tuple\[HardExceptionView, \.\.\.\] = \(([\s\S]*?)^\)/m,
  );
  if (!match) throw new Error(`HARD_EXCEPTIONS not found in ${PY_SCHEDULE_CARD}`);
  return resolveNames([...match[1].matchAll(/kind=(\w+)/g)].map((m) => m[1]));
}

function unattendedKinds(): string[] {
  const match = read(PY_UNATTENDED_POLICY).match(
    /^UNATTENDED_HARD_EXCEPTION_KINDS[^=]*= frozenset\(\s*\{([^}]*)\}\s*\)/m,
  );
  if (!match) throw new Error(`frozenset not found in ${PY_UNATTENDED_POLICY}`);
  const names = match[1].split(",").map((name) => name.trim());
  return resolveNames(names.filter(Boolean));
}

function chatLocale(locale: string): Record<string, unknown> {
  return JSON.parse(read(`src/i18n/locales/${locale}/chat.json`)) as Record<string, unknown>;
}

describe("hard exception kinds stay identical across sidecar / TS / i18n", () => {
  it("HARD_EXCEPTION_KIND 与 schedule_card.HARD_EXCEPTIONS 逐项相同", () => {
    const sidecar = scheduleCardKinds();
    expect(sidecar.length).toBeGreaterThan(0);
    expect(new Set(sidecar).size).toBe(sidecar.length);
    expect([...Object.values(HARD_EXCEPTION_KIND)].sort()).toEqual([...sidecar].sort());
  });

  it("schedule_card.HARD_EXCEPTIONS 包含 unattended_policy 的回执 kind", () => {
    const card = new Set(scheduleCardKinds());
    const blocked = unattendedKinds();
    expect(blocked.length).toBeGreaterThan(0);
    for (const kind of blocked) expect(card.has(kind), kind).toBe(true);
  });

  it.each(EDITED_LOCALES)("%s：每个 kind 都有非空文案，另有「其他」", (locale) => {
    const messages = chatLocale(locale);
    for (const kind of scheduleCardKinds()) {
      expect(isKnownHardExceptionKind(kind), kind).toBe(true);
      const text = messages[hardExceptionKey(kind)];
      expect(typeof text === "string" && text.length > 0, `${locale} ${kind}`).toBe(true);
    }
    expect(typeof messages[HARD_EXCEPTION_OTHER_KEY]).toBe("string");
  });
});
