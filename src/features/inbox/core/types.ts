/**
 * 协作收件箱 core 类型。只描述「收件箱里的一行」和「谁在说话」，与具体来源无关；
 * 各来源（0.4.5 只有 share）在 adapters/ 里映射进来。core 不 import 任何来源模块。
 */
import type { SOURCE_KIND, SPEAKER_KIND } from "./constants";

type ValueOf<T> = T[keyof T];

export type SourceKind = ValueOf<typeof SOURCE_KIND>;
export type SpeakerKind = ValueOf<typeof SPEAKER_KIND>;

/** `<source_kind>:<conversation_id>`，只能经 buildThreadKey / parseThreadKey 得到。 */
export type InboxThreadKey = string & { readonly __brand: "InboxThreadKey" };

export interface InboxThreadKeyParts {
  source_kind: SourceKind;
  conversation_id: string;
}

export interface SpeakerPerson {
  user_uuid: string;
  display_name: string;
  avatar_url: string | null;
}

export interface SelfSpeaker {
  kind: typeof SPEAKER_KIND.SELF;
  person: SpeakerPerson;
}

export interface ColleagueSpeaker {
  kind: typeof SPEAKER_KIND.COLLEAGUE;
  person: SpeakerPerson;
}

/**
 * 某人的 Agent 代为发言（契约 author_kind=agent）。身份仍是 owner 本人。
 * 署名「{{name}}的 Agent」用 signature_name 插值；label 是服务端原样下发的 agent_label，可能缺失。
 */
export interface AgentSpeaker {
  kind: typeof SPEAKER_KIND.AGENT;
  owner: SpeakerPerson;
  owner_is_self: boolean;
  label: string | null;
  signature_name: string;
}

export type Speaker = SelfSpeaker | ColleagueSpeaker | AgentSpeaker;

/** 映射 Speaker 所需的来源无关输入（adapter 负责把来源字段翻译成这里的形状）。 */
export interface SpeakerInput {
  person: SpeakerPerson;
  is_agent: boolean;
  agent_label?: unknown;
  self_user_uuid: string | null;
}

export interface InboxItem {
  /** 收件箱行的稳定 id（通知 id 或会话 id），聚合通知原地更新时不变。 */
  id: string;
  source_kind: SourceKind;
  thread_key: InboxThreadKey;
  title: string;
  preview: string;
  speaker: Speaker | null;
  created_at: string | null;
  updated_at: string | null;
  read: boolean;
  revoked: boolean;
  /** 聚合通知 payload.unread_count（契约 R3）；来源没有时省略。 */
  unread_count?: number;
  /** 聚合通知 payload.latest_seq（契约 R3）；来源没有时省略。 */
  latest_seq?: number;
}

/** 宿主事件 `inbox:changed` 的 payload。 */
export interface InboxChangedPayload {
  source_kind: SourceKind;
  thread_key: InboxThreadKey;
}
