import {
  PREF_KEY_CHAT_WORKSPACE_CUSTOM_LAYOUT,
  PREF_KEY_CHAT_WORKSPACE_PROFILES,
} from "../components/Layout/layoutPrefs";
import type { ChatPaneHiddenFlags } from "../features/chat-workspace/chatPaneVisibility";
import type { TabKindPaneBinding } from "./editorSplitLayout";
import { BINDABLE_TAB_KINDS } from "./editorTabs";
import { useUiPreferences } from "./uiPreferencesStore";
import {
  normalizeWorkspaceLayout,
  parseWorkspaceLayout,
  serializeWorkspaceLayout,
} from "./workspaceLayoutPrefs";
import { collectEditorPaneIds, type WorkspaceNode } from "./workspaceLayoutTree";

export const CUSTOM_LAYOUT_PROFILES_VERSION = 2;
export const CUSTOM_LAYOUT_PROFILES_MAX = 12;

/** 布局树之外、同样属于「这套工作区长什么样」的部分。 */
export interface WorkspacePanesSnapshot {
  hidden: ChatPaneHiddenFlags;
}

export interface CustomLayoutProfile {
  id: string;
  name: string;
  /** 与活跃布局同形的 `{ version, root }` JSON 字符串；含插件叶子。 */
  layoutJson: string;
  /** 可选的标签种类固定表（如终端底栏）。 */
  tabKindPane: TabKindPaneBinding;
  /**
   * 三栏显隐。v1 的预设没有这一项，读出来就是 `undefined`——那时候板块显隐不归预设
   * 管，应用时保持用户当前的显隐，不要拿默认值去冲。
   */
  panes?: WorkspacePanesSnapshot;
  updatedAt: string;
}

interface ProfilesPayload {
  version: number;
  profiles: CustomLayoutProfile[];
}

function createProfileId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `layout-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function sanitizeTabKindPane(value: unknown, editorPaneIds: readonly string[]): TabKindPaneBinding {
  if (!value || typeof value !== "object") return {};
  const allowed = new Set(editorPaneIds);
  const bindable = new Set<string>(BINDABLE_TAB_KINDS);
  const out: TabKindPaneBinding = {};
  for (const [kind, paneId] of Object.entries(value as Record<string, unknown>)) {
    if (bindable.has(kind) && typeof paneId === "string" && allowed.has(paneId)) {
      out[kind as keyof TabKindPaneBinding] = paneId;
    }
  }
  return out;
}

/** 旧快照没有 terminal 标记时按显示处理，保留 v1/v2 兼容。 */
function parsePanes(value: unknown): WorkspacePanesSnapshot | undefined {
  if (!value || typeof value !== "object") return undefined;
  const hidden = (value as { hidden?: unknown }).hidden;
  if (!hidden || typeof hidden !== "object") return undefined;
  const flags = hidden as Record<string, unknown>;
  const keys = ["file", "conversation", "editor"] as const;
  if (!keys.every((key) => typeof flags[key] === "boolean")) return undefined;
  return {
    hidden: {
      file: flags.file as boolean,
      conversation: flags.conversation as boolean,
      editor: flags.editor as boolean,
      terminal: typeof flags.terminal === "boolean" ? flags.terminal : false,
    },
  };
}

function parseProfile(value: unknown): CustomLayoutProfile | null {
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id.trim()) return null;
  if (typeof obj.name !== "string" || !obj.name.trim()) return null;
  let root: WorkspaceNode | null = null;
  if (typeof obj.layoutJson === "string") {
    try {
      root = parseWorkspaceLayout(JSON.parse(obj.layoutJson).root);
    } catch {
      root = null;
    }
  } else if (obj.root) {
    root = parseWorkspaceLayout(obj.root);
  }
  if (!root) return null;
  root = normalizeWorkspaceLayout(root);
  const layoutJson = serializeWorkspaceLayout(root);
  return {
    id: obj.id,
    name: obj.name.trim().slice(0, 64),
    layoutJson,
    tabKindPane: sanitizeTabKindPane(obj.tabKindPane, collectEditorPaneIds(root)),
    panes: parsePanes(obj.panes),
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : new Date().toISOString(),
  };
}

/** 旧单份自定义布局键的回退读取。退役：最早 0.5.0，届时 `WorkspaceLayoutPresetControls` 也不再订阅旧键。 */
function migrateLegacySingle(values: Record<string, string>): CustomLayoutProfile[] {
  const raw = values[PREF_KEY_CHAT_WORKSPACE_CUSTOM_LAYOUT];
  if (!raw) return [];
  try {
    const parsed = parseWorkspaceLayout(JSON.parse(raw).root ?? JSON.parse(raw));
    if (!parsed) return [];
    const root = normalizeWorkspaceLayout(parsed);
    return [
      {
        id: createProfileId(),
        name: "Custom",
        layoutJson: serializeWorkspaceLayout(root),
        tabKindPane: {},
        updatedAt: new Date().toISOString(),
      },
    ];
  } catch {
    return [];
  }
}

export function readCustomLayoutProfiles(values: Record<string, string>): CustomLayoutProfile[] {
  const raw = values[PREF_KEY_CHAT_WORKSPACE_PROFILES];
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as ProfilesPayload;
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.profiles)) {
        return migrateLegacySingle(values);
      }
      return parsed.profiles
        .map(parseProfile)
        .filter((profile): profile is CustomLayoutProfile => profile !== null)
        .slice(0, CUSTOM_LAYOUT_PROFILES_MAX);
    } catch {
      return migrateLegacySingle(values);
    }
  }
  return migrateLegacySingle(values);
}

export function writeCustomLayoutProfiles(profiles: CustomLayoutProfile[]): void {
  const payload: ProfilesPayload = {
    version: CUSTOM_LAYOUT_PROFILES_VERSION,
    profiles: profiles.slice(0, CUSTOM_LAYOUT_PROFILES_MAX),
  };
  useUiPreferences.getState().set(PREF_KEY_CHAT_WORKSPACE_PROFILES, JSON.stringify(payload));
}

export function profileRoot(profile: CustomLayoutProfile): WorkspaceNode | null {
  try {
    const root = parseWorkspaceLayout(JSON.parse(profile.layoutJson).root);
    return root ? normalizeWorkspaceLayout(root) : null;
  } catch {
    return null;
  }
}

export function upsertCustomLayoutProfile(input: {
  name: string;
  root: WorkspaceNode;
  tabKindPane?: TabKindPaneBinding;
  panes?: WorkspacePanesSnapshot;
  existingId?: string;
}): CustomLayoutProfile[] {
  const name = input.name.trim().slice(0, 64);
  if (!name) return readCustomLayoutProfiles(useUiPreferences.getState().values);
  const layoutJson = serializeWorkspaceLayout(input.root);
  const tabKindPane = sanitizeTabKindPane(
    input.tabKindPane ?? {},
    collectEditorPaneIds(input.root),
  );
  const current = readCustomLayoutProfiles(useUiPreferences.getState().values);
  const now = new Date().toISOString();
  const byId = input.existingId
    ? current.findIndex((profile) => profile.id === input.existingId)
    : -1;
  const byName = current.findIndex(
    (profile) => profile.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
  );
  const targetIndex = byId >= 0 ? byId : byName;
  let next: CustomLayoutProfile[];
  if (targetIndex >= 0) {
    next = current.map((profile, index) =>
      index === targetIndex
        ? {
            ...profile,
            name,
            layoutJson,
            tabKindPane,
            panes: input.panes,
            updatedAt: now,
          }
        : profile,
    );
  } else {
    const created: CustomLayoutProfile = {
      id: createProfileId(),
      name,
      layoutJson,
      tabKindPane,
      panes: input.panes,
      updatedAt: now,
    };
    next = [created, ...current].slice(0, CUSTOM_LAYOUT_PROFILES_MAX);
  }
  writeCustomLayoutProfiles(next);
  return next;
}

export function deleteCustomLayoutProfile(id: string): CustomLayoutProfile[] {
  const next = readCustomLayoutProfiles(useUiPreferences.getState().values).filter(
    (profile) => profile.id !== id,
  );
  writeCustomLayoutProfiles(next);
  return next;
}
