/**
 * 能力（docs/手机随行配对方案.md §6.9）：技能与插件，与桌面输入框的能力面板同源。
 *
 * - 技能：`fetchSkillList()`（面板同一份）；发送时正文里的 `#技能名` 换成 `explicitSkills`，
 *   与桌面在输入框里插入技能 chip 后发送一致（桌面只认 chip，纯文本 `#xx` 不触发，所以这里按名字核对）。
 * - 插件：`usePluginActivationStore`；`plugin.toggle` 走面板同一个按对话开关，常驻插件不受影响。
 */
import type { MobileAck } from "../../api/mobile";
import { fetchSkillList } from "../../components/Chat/chatHelpers";
import {
  activationMode,
  activationThreadKey,
  threadActivatedIds,
  usePluginActivationStore,
} from "../plugin-workspace/pluginActivationStore";
import { ACK, fail, str, type Body } from "./bridgeAck";
import { findThread } from "./bridgeView";
import { contentEtag } from "./models";
import { fitInOrder } from "./snapshot";

const SKILL_DETAIL_LIMIT = 160;
/** 能力清单的字节预算：ack 单帧要在 64 KiB 内。 */
const CAPABILITIES_BYTE_BUDGET = 44 * 1024;
/** 按桌面 chip 的存储格式 `#name`（`SKILL_TOKEN_PREFIX`）识别；桌面输入框用 `/` 唤菜单，存储仍是 `#`。 */
const SKILL_TOKEN_RE = /(?:^|\s)#([\w.-]+)/g;

export type MobileSkill = { name: string; detail: string };
export type MobilePlugin = { id: string; name: string; resident: boolean; enabled: boolean };

const clipLine = (text: string, limit: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
};

export function pluginsFor(threadId: string | null): MobilePlugin[] {
  const state = usePluginActivationStore.getState();
  const active = new Set(threadActivatedIds(state, activationThreadKey(threadId)));
  return state.catalog.map((plugin) => {
    const resident = activationMode(state, plugin.pluginId) === "resident";
    return {
      id: plugin.pluginId,
      name: plugin.pluginDisplayName || plugin.pluginName,
      resident,
      enabled: resident || active.has(plugin.pluginId),
    };
  });
}

/** capabilities.list {conversation_id?, etag?}：插件的 enabled 按这个对话算，不给就按新对话。 */
export async function handleCapabilities(body: Body): Promise<MobileAck> {
  const threadId = str(body.conversation_id) || null;
  if (threadId && !findThread(threadId)) return fail(ACK.NOT_FOUND);
  const skills = fitInOrder(
    (await fetchSkillList()).map((skill) => ({
      name: skill.name,
      detail: clipLine(skill.description, SKILL_DETAIL_LIMIT),
    })),
    CAPABILITIES_BYTE_BUDGET,
  );
  const items = { skills, plugins: pluginsFor(threadId) };
  const etag = contentEtag(items);
  if (str(body.etag) === etag) return { ok: true, body: { not_modified: true, etag } };
  return { ok: true, body: { items, etag } };
}

/**
 * plugin.toggle {conversation_id, id, on}：与桌面能力面板点插件相同，按对话记住。
 * 手机放宽期间点亮本电脑模式插件由宿主先行拦截（手机安全档契约 §7.8.2 第 2 层），到不了这里。
 */
export async function handlePluginToggle(body: Body): Promise<MobileAck> {
  const threadId = str(body.conversation_id);
  const pluginId = str(body.id);
  if (typeof body.on !== "boolean" || !pluginId) return fail(ACK.BAD_REQUEST);
  if (!findThread(threadId)) return fail(ACK.NOT_FOUND);
  const store = usePluginActivationStore.getState();
  if (!store.catalog.some((plugin) => plugin.pluginId === pluginId)) {
    return fail(ACK.NOT_FOUND, "plugin not found");
  }
  if (activationMode(store, pluginId) === "resident") {
    return fail(ACK.BAD_REQUEST, "resident plugins are always on");
  }
  const key = activationThreadKey(threadId);
  const current = usePluginActivationStore.getState();
  if (threadActivatedIds(current, key).includes(pluginId) !== body.on) {
    current.toggleForThread(key, pluginId);
  }
  return { ok: true, body: { plugins: pluginsFor(threadId) } };
}

/**
 * 新对话随第一条消息带来的插件开关（`message.send` 的 `plugins: [{id, on}]`）：在发送前落到
 * 这条对话上，第一条消息就按它走。未知插件、常驻插件、格式不对的项直接跳过，不影响发送。
 */
export function applyPluginSwitches(threadId: string, raw: unknown): void {
  if (!Array.isArray(raw)) return;
  const store = usePluginActivationStore.getState();
  const key = activationThreadKey(threadId);
  for (const item of raw) {
    const entry = (item && typeof item === "object" ? item : {}) as Body;
    const pluginId = str(entry.id);
    if (!pluginId || typeof entry.on !== "boolean") continue;
    if (!store.catalog.some((plugin) => plugin.pluginId === pluginId)) continue;
    if (activationMode(store, pluginId) === "resident") continue;
    const current = usePluginActivationStore.getState();
    if (threadActivatedIds(current, key).includes(pluginId) !== entry.on) {
      current.toggleForThread(key, pluginId);
    }
  }
}

/**
 * 这一轮点名的技能：`body.skills`（手机从清单里选的）加上正文里的 `#名字`，
 * 只认桌面当前启用的；顺序与去重同桌面 chip。
 */
export async function skillsIn(text: string, picked: unknown = undefined): Promise<string[]> {
  const listed = Array.isArray(picked)
    ? picked.filter((value): value is string => typeof value === "string")
    : [];
  const named = [...listed, ...[...text.matchAll(SKILL_TOKEN_RE)].map((match) => match[1])];
  if (named.length === 0) return [];
  const known = new Set((await fetchSkillList()).map((skill) => skill.name));
  return [...new Set(named.filter((name) => known.has(name)))];
}
