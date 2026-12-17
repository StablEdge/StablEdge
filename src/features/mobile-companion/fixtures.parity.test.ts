/**
 * 共用夹具对拍：src-tauri/tests/fixtures/mobile/*.json 同时喂给 Rust 投影（src-tauri/tests/mobile_fixtures.rs）
 * 和这里的 TS 桥，两边对同一份期望帧逐帧比对，口径不一致时哪边跑不过就是哪边偏了。
 *
 * 只是测试，不改桥的逻辑。夹具的 `inputs` 是 Rust `BridgeInput` 的形状，这里灌进各 store / 替身：
 * - chatStore、workspaceStore 用替身；队列、侧栏分组、卡片限时用真 store 的 setState；
 * - activity / usage / artifacts / setting / safety / 算好的待确定项（`needs`）是调用方的输入，对应模块打桩原样返回；
 *   待答表原样（`decision_items`）走真的 `decisionNeeds`（含镜像去重）；
 * - `locale` 走真的 `initI18n`（缺省 zh-CN），`workspace_root` 给 workspaceStore 替身的活动工作区；
 * - `hints` 只给 Rust 用（TS 自己从段里算），夹具保证两边算出来一样；审批详情、系统提示、提问摘要与来源、
 *   图表降级文本不打桩，两边都从段里现算（宿主没有提示时也现算，见 phone_hints_*.json）。
 * 另有一组常量表对照：宿主侧投影照抄的工具 id / 旧名 / 探索工具 / gate 拒绝码与 TS 逐项一致。
 *
 * 步骤映射（假定时器，桥的 flush 是 500ms 防抖）：
 * - connect：重置桥、上线 devices，逐台发 sync；第一份快照之前的帧（基线为空时的补推、首次 projects.changed）丢弃。
 * - project：时钟拨到 at - 500，灌输入，借 `turn.stop`（对话不存在）排一次 flush，再走 500ms，flush 正好在 at。
 *   被限流压住的重刷定时器随 setSystemTime 平移，也在下一步的 at 触发，与 Rust 的 reschedule 一致。
 * - open / close / sync / thinking：对应的入站帧；mark_declined 写进 declinedByPhone。
 * - `rust_only` 的步骤跳过；cursor 归一：第一份快照记 1，之后再加上跳过步骤期望里的帧数。
 * - reschedule / next_deadline 只在 Rust 侧比。
 */
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonValue } from "../../generated/commands";
import {
  expand,
  rustNumberPairs,
  rustPairs,
  rustStrings,
  type Json,
  type Loose,
} from "./fixturesParityTestUtils";

const chat = vi.hoisted(() => ({ state: {} as Loose }));
const fx = vi.hoisted(() => ({ input: {} as Loose, workspaces: [] as Loose[] }));
const pushed = vi.hoisted(() => [] as Array<{ deviceId: string | null; kind: string; body: any }>);

vi.mock("../../stores/chatStore", () => ({
  useChatStore: { getState: () => chat.state, subscribe: () => () => undefined },
}));
vi.mock("../../stores/modelStore", async () => ({
  getRingContextWindow: (await import("../../stores/modelCatalog")).getRingContextWindow,
  useModelStore: {
    getState: () => ({ models: [], selectedModelKey: "", modelByThread: {}, effortByModel: {} }),
    subscribe: () => () => undefined,
  },
  resolveThreadModelKey: () => "",
  resolveThreadThinking: () => true,
  resolveModelEffort: () => null,
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: {
    getState: () => ({
      state: {
        workspaces: fx.workspaces,
        active_workspace: fx.input.workspace_root ? { path: fx.input.workspace_root } : null,
      },
    }),
    subscribe: () => () => undefined,
  },
}));
vi.mock("../plugin-workspace/agentBindings", () => ({ bindingsForThread: () => [] }));
vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn(async () => null) }));
vi.mock("../../stores/chatActions/threadForkAction", () => ({ threadForkBlocker: () => null }));
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));
vi.mock("../../api/mobile", () => ({
  pushToMobile: async (deviceId: string | null, kind: string, body: unknown) => {
    pushed.push({ deviceId, kind, body });
    return 1;
  },
  ackMobile: async () => true,
  getMobileStatus: async () => ({ devices: [] }),
}));

// 调用方算好的输入：原样返回夹具里的值（Rust 侧同名字段直接透传）。
const threadOf = (id: string): Loose | undefined =>
  (fx.input.threads ?? []).find((thread: Loose) => thread.meta?.id === id);
vi.mock("./bridgeActivity", async (importOriginal) => ({
  ...(await importOriginal<Loose>()),
  activityOf: (id: string) => {
    const thread = threadOf(id);
    if (!thread?.activity) return undefined;
    return thread.usage ? { ...thread.activity, context: thread.usage } : thread.activity;
  },
  hydrateUsage: () => undefined,
}));
vi.mock("./bridgeArtifacts", async (importOriginal) => ({
  ...(await importOriginal<Loose>()),
  artifactsSummary: (id: string) => threadOf(id)?.artifacts ?? undefined,
}));
vi.mock("./bridgeModels", async (importOriginal) => ({
  ...(await importOriginal<Loose>()),
  conversationSetting: (id: string) => {
    const setting = threadOf(id)?.setting ?? {};
    return {
      model_key: setting.model_key ?? null,
      effort: setting.effort ?? null,
      mode: setting.mode ?? "agent",
    };
  },
}));
vi.mock("./bridgeDecisions", async (importOriginal) => {
  const original = await importOriginal<Loose>();
  return {
    ...original,
    // Rust 同口径：算好的原样透传，待答表现算。
    currentDecisionNeeds: (live: ReadonlySet<string>) => [
      ...(fx.input.needs ?? []),
      ...original.decisionNeeds(fx.input.decision_items ?? [], live),
    ],
    takeDecisionOutcome: (id: string) =>
      (fx.input.answered_decisions ?? []).includes(id) ? "answered" : undefined,
  };
});
vi.mock("../thread-safety/safetySummary", async (importOriginal) => ({
  ...(await importOriginal<Loose>()),
  safetySummaryOf: (id: string) => {
    const safety = threadOf(id)?.safety ?? {};
    return {
      thread_safety_level: safety.level ?? null,
      thread_safety_source: safety.source ?? null,
      thread_safety_expires_at: safety.expires_at ?? null,
      thread_safety_revision: safety.revision ?? null,
    };
  },
}));

import { EXPLORATION_TOOL_NAMES } from "../../components/Chat/constants";
import { INVISIBLE_CODE_POINT_RANGES } from "../abilities/install-approval/constants";
import { TOOL_LABEL_ALIASES, TOOL_LABEL_IDS } from "../../entities/tool-label/constants";
import { initI18n } from "../../i18n";
import { useCardTimeoutStore } from "../../stores/cardTimeoutStore";
import { GATE_DENIED_CODES } from "../chat/tool-output/constants";
import { useQueuedMessageStore } from "../../stores/queuedMessageStore";
import { useSidebarFolderStore } from "../chat/sidebarFolders/sidebarFolderStore";
import { declinedByPhone } from "./bridgeNeeds";
import { handleInbound, resetMobileBridgeForTest } from "./mobileBridge";

const FIXTURE_DIR = new URL("../../../src-tauri/tests/fixtures/mobile/", import.meta.url);
/** mobileBridge.ts `FLUSH_MS`。 */
const FLUSH_MS = 500;
/** 让 project 步骤排上 flush 的入站帧：对话不存在，withFlush 照样排一次推送。 */
const FLUSH_PROBE = "__flush__";
const ARCHIVED_AT = "2024-01-01T00:00:00Z";
/** 夹具没写 `locale` 时的宿主语言（与 Rust `Texts::default` 一致）。 */
const DEFAULT_LOCALE = "zh-CN";

// ── 把 BridgeInput 灌进 store（分组镜像设为已从宿主拉过，不碰宿主）──
async function apply(input: Loose): Promise<void> {
  fx.input = input;
  await initI18n(input.locale ?? DEFAULT_LOCALE);
  const threads: Loose[] = input.threads ?? [];
  const byId = <T>(pick: (thread: Loose) => T | undefined) =>
    Object.fromEntries(
      threads.flatMap((t) => (pick(t) === undefined ? [] : [[t.meta.id, pick(t) as T]])),
    );
  chat.state = {
    threads: threads.map(({ meta }) => ({
      id: meta.id,
      title: meta.title ?? "",
      createdAt: 0,
      updatedAt: meta.updated_at ?? 0,
      ...(meta.is_pinned ? { isPinned: true } : {}),
      ...(meta.workspace_uuid ? { workspaceUuid: meta.workspace_uuid } : {}),
    })),
    segmentsByThread: byId((t) =>
      (t.segments ?? []).map((segment: Loose) => ({ ...segment, threadId: t.meta.id })),
    ),
    renderPagesByThread: {},
    streamingByThread: byId((t) => (t.streaming ? true : undefined)),
    modeTransitioningByThread: byId((t) => (t.mode_transitioning ? true : undefined)),
    statusTextByThread: byId((t) => t.status_text ?? undefined),
    errorNoticeByThread: byId((t) =>
      t.error_notice ? { decision: { canRetry: Boolean(t.error_notice.can_retry) } } : undefined,
    ),
    fileOutputsByThread: {},
    modeByThread: {},
    stopStreaming: vi.fn(),
    ensureThreadHydrated: async () => undefined,
  };
  const projects: Loose[] = input.projects ?? [];
  fx.workspaces = projects.map((project) => ({
    uuid: project.id,
    name: project.name ?? "",
    is_pinned: Boolean(project.pinned),
    kind: project.kind ?? undefined,
    archived_at: project.archived ? ARCHIVED_AT : null,
  }));
  useQueuedMessageStore.setState({
    queueByThread: byId((t) =>
      t.queue?.length
        ? t.queue.map((item: Loose) => ({ id: item.id, options: { content: item.content } }))
        : undefined,
    ),
  } as never);
  useSidebarFolderStore.setState({
    foldersByWorkspace: Object.fromEntries(projects.map((p) => [p.id, p.folders ?? []])),
    folderIdByThread: byId((t) => t.folder_id ?? undefined),
    loaded: true,
  } as never);
  const timeouts = input.card_timeouts ?? {};
  useCardTimeoutStore.setState({
    loaded: Boolean(timeouts.loaded),
    untimed: timeouts.untimed ?? [],
    confirmedUntimed: timeouts.confirmed_untimed ?? [],
    releasedAt: timeouts.released_at ?? {},
  } as never);
}

// ── 逐步执行 ──

const inbound = (device: string, type: string, body: Loose) =>
  handleInbound({ device_id: device, frame_id: `f-${type}`, type, body: body as JsonValue });

type Step = Loose & { op: string };

async function runStep(step: Step, inputs: Loose): Promise<void> {
  const input = async () => {
    const found = inputs[step.input];
    if (!found) throw new Error(`unknown input ${step.input}`);
    await apply(found);
  };
  switch (step.op) {
    case "connect":
      vi.setSystemTime(step.at);
      resetMobileBridgeForTest(step.devices);
      await input();
      for (const device of step.devices) await inbound(device, "sync", {});
      return;
    case "project":
      vi.setSystemTime(step.at - FLUSH_MS);
      await input();
      await inbound("", "turn.stop", { conversation_id: FLUSH_PROBE });
      vi.advanceTimersByTime(FLUSH_MS);
      return;
    case "sync":
      vi.setSystemTime(step.at);
      await input();
      await inbound(step.device, "sync", {});
      return;
    case "open":
      vi.setSystemTime(step.at);
      await input();
      await inbound(step.device, "conversation.open", { conversation_id: step.conversation_id });
      return;
    case "close":
      await inbound(step.device, "conversation.close", { conversation_id: step.conversation_id });
      return;
    case "thinking": {
      await input();
      const ack = await inbound("", "message.thinking", {
        conversation_id: step.conversation_id,
        message_id: step.message_id,
      });
      expect(ack.ok ? ack.body : null).toEqual(step.expect_thinking ?? null);
      return;
    }
    case "mark_declined":
      declinedByPhone.add(step.need_id);
      return;
    default:
      throw new Error(`step op ${step.op} has no TS mapping (mark it rust_only)`);
  }
}

function loadFixtures(): Array<[string, Loose]> {
  const names = readdirSync(FIXTURE_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();
  return names.map((name) => [name, JSON.parse(readFileSync(new URL(name, FIXTURE_DIR), "utf-8"))]);
}

// 首次初始化在真定时器下做（i18next 的 init 用 setTimeout 推迟加载），之后每步只切换语言。
beforeAll(async () => {
  await initI18n(DEFAULT_LOCALE);
});

beforeEach(() => {
  vi.useFakeTimers();
  pushed.length = 0;
});

afterEach(() => {
  resetMobileBridgeForTest();
  vi.useRealTimers();
});

describe("mobile shared fixtures (TS bridge)", () => {
  it.each(loadFixtures())("%s", async (_file, doc) => {
    const defs: Loose = doc.defs ?? {};
    const inputs = expand(doc.inputs ?? {}, defs) as Loose;
    const steps = expand(doc.steps ?? [], defs) as Step[];
    let offset = 0;
    let skipped = 0;
    for (const [index, step] of steps.entries()) {
      const expected = (step.expect ?? []) as Json[];
      if (step.rust_only) {
        skipped += expected.length;
        continue;
      }
      pushed.length = 0;
      await runStep(step, inputs);
      let frames = pushed.splice(0);
      if (step.op === "connect") {
        const first = frames.findIndex((frame) => frame.kind === "snapshot");
        const label = `${doc.name}: step ${index} connect without snapshot`;
        expect(first, label).toBeGreaterThanOrEqual(0);
        frames = frames.slice(first);
        offset = Number(frames[0].body.cursor) - 1;
        skipped = 0;
      }
      const actual = frames.map(({ deviceId, kind, body }) => {
        const plain = JSON.parse(JSON.stringify(body)) as Loose;
        if (typeof plain.cursor === "number") plain.cursor = plain.cursor - offset + skipped;
        return { device: deviceId, type: kind, body: plain };
      });
      expect(actual, `${doc.name}: step ${index} (${step.op})`).toEqual(expected);
    }
  });
});

describe("host-side projection constants match TS", () => {
  it("tool label ids and aliases (tool_label.rs)", () => {
    expect(rustStrings("tool_label.rs", "TOOL_LABEL_IDS")).toEqual([...TOOL_LABEL_IDS]);
    expect(rustPairs("tool_label.rs", "TOOL_LABEL_ALIASES")).toEqual(
      Object.entries(TOOL_LABEL_ALIASES),
    );
  });

  it("exploration tools and gate denied codes (tool_kinds.rs)", () => {
    expect(rustStrings("tool_kinds.rs", "EXPLORATION_TOOL_NAMES")).toEqual([
      ...EXPLORATION_TOOL_NAMES,
    ]);
    expect(rustStrings("tool_kinds.rs", "GATE_DENIED_CODES")).toEqual([...GATE_DENIED_CODES]);
  });

  it("invisible code point ranges (visible_text.rs)", () => {
    expect(rustNumberPairs("visible_text.rs", "INVISIBLE_CODE_POINT_RANGES")).toEqual(
      INVISIBLE_CODE_POINT_RANGES.map(([lo, hi]) => [lo, hi]),
    );
  });
});
