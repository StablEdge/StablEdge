import type { LIBRARY_STATUS, MEMBER_STATE, ROLE_CAPABILITY, TEAM_SUBPAGE } from "./constants";
import type { AgentFileOutput, RenderTurn } from "../../entities/chat/renderTypes";
import type { RoleAppearance } from "./roleAppearance";

export type RoleCapability = (typeof ROLE_CAPABILITY)[keyof typeof ROLE_CAPABILITY];
export type MemberState = (typeof MEMBER_STATE)[keyof typeof MEMBER_STATE];
export type TeamSubpage = (typeof TEAM_SUBPAGE)[keyof typeof TEAM_SUBPAGE];
export type LibraryStatus = (typeof LIBRARY_STATUS)[keyof typeof LIBRARY_STATUS];

export interface TeamRole {
  id: string;
  name: string;
  /** 负责人靠它挑选成员。 */
  description: string;
  capability: RoleCapability;
  /** `null` 表示跟随子代理模型槽位。 */
  model: string | null;
  tools: string[];
  /** 只是角色层正文；约束层与安全边界由能力档位决定，不在这里。 */
  rolePrompt: string;
  appearance: RoleAppearance;
}

/** 导入角色时本机缺的能力：没装或当前档位不允许的工具、本机模型目录里没有的模型。 */
export interface RoleImportMissing {
  tools: string[];
  model: string | null;
}

export interface TeamLimits {
  budgetTokens: number;
}

export interface Team {
  id: string;
  name: string;
  description: string;
  leadRoleId: string;
  memberRoleIds: string[];
  limits: TeamLimits;
  allowRecruit: boolean;
}

/** 群聊里 @ 到某个成员的话，排进它的队列，等它手上的事做完再处理。 */
export interface QueueItem {
  id: string;
  /** `user`、`lead`，或成员的角色 id。 */
  from: string;
  text: string;
}

export interface RunMember {
  roleId: string;
  state: MemberState;
  activity?: string;
  /** 0–100，只在工作中时有意义。 */
  progress?: number;
  queue: QueueItem[];
  /** 负责人在这次运行里临时招募，不在团队定义里。 */
  temporary?: boolean;
}

export interface TeamMessage {
  id: string;
  /** `user`、`lead`，或成员的角色 id。 */
  speaker: string;
  text: string;
  time: string;
  /** 被 @ 的成员角色 id。 */
  mentions?: string[];
  /** 用户 @ 了成员：这句话直接交给他们，不经负责人分派。 */
  direct?: boolean;
  /**
   * 成员之间的一问一答。`peer` 是另一方的角色 id（提问时是被问的同事，回答时是提问的人）；
   * `state` 只在提问上：还在等回答，或没等到。
   */
  consult?: { kind: "ask" | "reply"; peer: string; state?: "waiting" | "missed" };
  /** 负责人的回复按 markdown 渲染；`streaming` 时还在生成。 */
  markdown?: boolean;
  streaming?: boolean;
  /** 成员这次没做完（出错或被中止）。 */
  failed?: boolean;
  /** 成员没做完，在群里向负责人提问，等他回复。 */
  asksLead?: boolean;
  /** 成员交付时是否打了勾；没经过 `team_wait` 交回（第 1 期的记录）时没有。 */
  ticked?: boolean;
  /** 负责人给正在干活的成员补充要求。 */
  steer?: boolean;
  /** 负责人验收或打回一张卡片。 */
  verdict?: { accepted: boolean; title: string; reason: string };
  /** 用户在负责人忙的时候发的话：已转给负责人，或排着等这一轮结束再发。 */
  relay?: "relayed" | "queued";
  /** 等用户回答的提问或审批，用对话页同一张卡片。 */
  card?: OfficeCardPart;
  /** 负责人一段连续的发言（思考、工具、正文），交给对话页的正文渲染；`text` 是其中的正文，供复制。 */
  body?: RenderTurn;
  /** 负责人这一轮登记的产出文件，跟在这一轮最后一条发言下。 */
  outputs?: AgentFileOutput[];
  /** 成员这次的过程在他隐藏线程里的位置，「展开过程」时读出。 */
  process?: { threadId: string; workerId: string };
  /** 成员交付时列出的文件路径。 */
  files?: string[];
  /** 这一轮超了团队预算（`NOTICE_SPEAKER` 的提示）。 */
  budget?: { spent: number; limit: number };
}

export type OfficeCardPart = Extract<
  RenderTurn["parts"][number],
  { type: "ask_question" | "tool_permission" }
>;

export interface TeamConversation {
  id: string;
  teamId: string;
  title: string;
  updatedAt: string;
  leadActivity?: string;
  members: RunMember[];
  messages: TeamMessage[];
}
