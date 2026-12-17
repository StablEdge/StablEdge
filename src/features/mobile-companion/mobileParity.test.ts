/**
 * 宿主投影的输入对拍（齐5）：`src-tauri/tests/fixtures/mobile/gui_input_*.json` 引用的共用夹具里，
 * 每份 `inputs` 先照 fixtures.parity.test.ts 的口径灌进各 store / 替身，再由 `buildBridgeInput()` 拼回
 * Rust `BridgeInput`，逐字段与夹具原样比对。Rust 侧 mobile_fixtures/window.rs 拿同一份输入按窗口的送法
 * 跑 `WindowProjection`、比期望帧，两头合起来就是「图形版窗口送的输入 → 宿主推的帧」。
 *
 * 不比的字段：`now` / `online` / `viewing`（宿主自己维护）、`needs`（图形版改送待答表原样
 * `decision_items`）、`answered_decisions`（运行时由待答表变化记下，夹具里是结论）、各对话的
 * `hints`（只给 Rust 用）与 `usage`（图形版已并进 `activity.context`，这里按并好的比）。
 */
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { expand, type Loose } from "./fixturesParityTestUtils";

const chat = vi.hoisted(() => ({ state: {} as Loose }));
const fx = vi.hoisted(() => ({ input: {} as Loose, workspaces: [] as Loose[] }));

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
vi.mock("../../platform/windowIdentity", () => ({ isMainWindow: () => true }));

// 调用方算好的输入：原样返回夹具里的值（同 fixtures.parity.test.ts）。
const threadOf = (id: string): Loose | undefined =>
  (fx.input.threads ?? []).find((thread: Loose) => thread.meta?.id === id);
vi.mock("./bridgeActivity", async (importOriginal) => ({
  ...(await importOriginal<Loose>()),
  activityOf: (id: string) => {
    const thread = threadOf(id);
    if (!thread?.activity) return undefined;
    return thread.usage ? { ...thread.activity, context: thread.usage } : thread.activity;
  },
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

import { initI18n } from "../../i18n";
import { useCardTimeoutStore } from "../../stores/cardTimeoutStore";
import { useQueuedMessageStore } from "../../stores/queuedMessageStore";
import { useSidebarFolderStore } from "../chat/sidebarFolders/sidebarFolderStore";
import { usePendingQuestionsStore } from "../issues/questions/pendingQuestionsStore";
import { buildBridgeInput } from "./bridgeInput";

const FIXTURE_DIR = new URL("../../../src-tauri/tests/fixtures/mobile/", import.meta.url);
const GUI_INPUT_PREFIX = "gui_input_";
const ARCHIVED_AT = "2024-01-01T00:00:00Z";
/** 夹具没写 `locale` 时的宿主语言（与 Rust `Texts::default` 一致）。 */
const DEFAULT_LOCALE = "zh-CN";
const DEFAULT_MODE = "agent";
/** 不比的顶层字段 / 对话字段（原因见文件头）。 */
const NOT_COMPARED = ["now", "online", "viewing", "needs", "answered_decisions"] as const;
const THREAD_NOT_COMPARED = ["usage", "hints"] as const;
/** 灌 store 时给段落加的归属（落盘形状里没有）。 */
const SEGMENT_THREAD = "threadId";

// ── 把 BridgeInput 灌进 store（同 fixtures.parity.test.ts 的 apply，另灌待答表） ──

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
  } as never);
  const timeouts = input.card_timeouts ?? {};
  useCardTimeoutStore.setState({
    loaded: Boolean(timeouts.loaded),
    untimed: timeouts.untimed ?? [],
    confirmedUntimed: timeouts.confirmed_untimed ?? [],
    releasedAt: timeouts.released_at ?? {},
  } as never);
  usePendingQuestionsStore.setState({ items: input.decision_items ?? [], loaded: true } as never);
}

// ── 夹具输入按 Rust 的缺省补齐（`#[serde(default)]`），即宿主反序列化后看到的样子 ──

function expectedThread(thread: Loose): Loose {
  const meta: Loose = thread.meta ?? {};
  const setting: Loose = thread.setting ?? {};
  const safety: Loose = thread.safety ?? {};
  const notice: Loose | undefined = thread.error_notice;
  const activity = thread.activity
    ? { ...thread.activity, ...(thread.usage ? { context: thread.usage } : {}) }
    : null;
  return {
    meta: {
      id: meta.id,
      title: meta.title ?? "",
      updated_at: meta.updated_at ?? 0,
      is_pinned: Boolean(meta.is_pinned),
      workspace_uuid: meta.workspace_uuid ?? null,
    },
    segments: thread.segments ?? [],
    streaming: Boolean(thread.streaming),
    mode_transitioning: Boolean(thread.mode_transitioning),
    status_text: thread.status_text ?? null,
    error_notice: notice ? { can_retry: Boolean(notice.can_retry) } : null,
    queue: thread.queue ?? [],
    activity,
    artifacts: thread.artifacts ?? null,
    folder_id: thread.folder_id ?? null,
    setting: {
      model_key: setting.model_key ?? null,
      effort: setting.effort ?? null,
      mode: setting.mode ?? DEFAULT_MODE,
    },
    safety: {
      level: safety.level ?? null,
      source: safety.source ?? null,
      expires_at: safety.expires_at ?? null,
      revision: safety.revision ?? null,
    },
    harness: thread.harness ?? null,
  };
}

function expectedProject(project: Loose): Loose {
  return {
    id: project.id,
    name: project.name ?? "",
    pinned: Boolean(project.pinned),
    kind: project.kind ?? null,
    archived: Boolean(project.archived),
    folders: (project.folders ?? []).map((folder: Loose) => ({
      id: folder.id,
      name: folder.name,
      icon: folder.icon,
      color: folder.color,
      pinned: Boolean(folder.pinned),
    })),
  };
}

function expectedInput(input: Loose): Loose {
  const timeouts: Loose = input.card_timeouts ?? {};
  return {
    threads: (input.threads ?? []).map(expectedThread),
    decision_items: input.decision_items ?? [],
    locale: input.locale ?? DEFAULT_LOCALE,
    workspace_root: input.workspace_root ?? null,
    projects: (input.projects ?? []).map(expectedProject),
    card_timeouts: {
      loaded: Boolean(timeouts.loaded),
      untimed: timeouts.untimed ?? [],
      confirmed_untimed: timeouts.confirmed_untimed ?? [],
      released_at: timeouts.released_at ?? {},
    },
    attachment_sizes: input.attachment_sizes ?? {},
    // 完整输入每条对话都带段落（只省掉没变对话的是 buildHostInput）。
    segments_unchanged: [],
  };
}

function omit(value: Loose, keys: readonly string[]): Loose {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

/** 拼出的输入经一次 JSON（invoke 的序列化），去掉不比的字段，段落去掉灌 store 时加的 `threadId`。 */
function builtInput(): Loose {
  const built = JSON.parse(JSON.stringify(buildBridgeInput())) as Loose;
  expect(built.needs, "decisions travel as decision_items").toEqual([]);
  const threads = (built.threads as Loose[]).map((thread) => {
    expect(thread.usage, "usage folds into activity.context").toBeNull();
    expect(thread.hints, "hints stay host-side").toEqual({});
    const rest = omit(thread, THREAD_NOT_COMPARED);
    const segments = (rest.segments as Loose[]).map((segment) => omit(segment, [SEGMENT_THREAD]));
    const { activity = null, artifacts = null } = rest;
    return { ...rest, segments, activity, artifacts };
  });
  return { ...omit(built, NOT_COMPARED), threads };
}

function guiFixtures(): Array<[string, Loose]> {
  const names = readdirSync(FIXTURE_DIR)
    .filter((name) => name.startsWith(GUI_INPUT_PREFIX) && name.endsWith(".json"))
    .sort();
  const read = (name: string): Loose =>
    JSON.parse(readFileSync(new URL(name, FIXTURE_DIR), "utf-8")) as Loose;
  // gui_input 夹具只引用共用夹具（`base`），输入在 base 里。
  return names.map((name) => [name, read(read(name).base)]);
}

beforeAll(async () => {
  await initI18n(DEFAULT_LOCALE);
});

describe("host projection input (buildBridgeInput) matches the shared fixtures", () => {
  const fixtures = guiFixtures();

  it("has gui_input fixtures to compare", () => {
    expect(fixtures.length).toBeGreaterThan(0);
  });

  it.each(fixtures)("%s", async (_file, base) => {
    const inputs = expand(base.inputs ?? {}, base.defs ?? {}) as Loose;
    for (const [name, input] of Object.entries(inputs)) {
      await apply(input as Loose);
      expect(builtInput(), `${base.name}: input ${name}`).toEqual(expectedInput(input as Loose));
    }
  });
});
