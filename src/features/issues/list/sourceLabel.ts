/**
 * 来源标签上写什么（pages 命名空间的 i18n 键）。同事来的在「待接受」里有三种：派来的任务、请我的 Agent
 * 做事的请求、收到的转发点了「加入待办」，标签上分开写，接受前就能看出是哪一种；Agent 提出的新任务写
 * 「Agent 提议」。已经是任务的仍按来源类别写（「同事」「Agent」）。
 * 分哪一种用「待接受」统一条目的口径（`pending/pendingItem.ts` 的 `intakePendingSource`），不另判一套。
 */
import { INTAKE_SOURCE_KEY_PREFIX } from "../intake/constants";
import { intakePendingSource } from "../pending/pendingItem";
import { PENDING_SOURCE, type PendingSource } from "../pending/pendingItemConstants";
import { isExternalPlatformSource } from "../platformSource";
import { ISSUE_LIST_I18N_PREFIX } from "./constants";
import { EXTERNAL_SOURCE_TAG, type SourceTagKey } from "./filterConstants";
import type { IssueListRow } from "./groupRows";

const S = `${ISSUE_LIST_I18N_PREFIX}.source`;

/** 要另写的几种；不在表里的（GitHub、飞书、团队指派等外部来源）按来源类别写。 */
const PENDING_SOURCE_LABEL_KEY: Readonly<Partial<Record<PendingSource, string>>> = {
  [PENDING_SOURCE.colleagueTask]: `${S}.colleagueTask`,
  [PENDING_SOURCE.colleagueRequest]: `${S}.colleagueRequest`,
  [PENDING_SOURCE.colleagueShare]: `${S}.colleagueShare`,
  [PENDING_SOURCE.agentProposal]: `${S}.agentProposal`,
};

function pendingSourceOf(row: IssueListRow): PendingSource | null {
  if (row.kind === "offer") return PENDING_SOURCE.colleagueTask;
  if (row.kind === "intake") return intakePendingSource(row.item);
  return null;
}

/**
 * 这一行的来源标签文字；`tag` 是这一行的来源类别（`sourceTagOf(row.source)`）。
 * 归在「外部平台」的规格表平台写它自己的名字（待接入那一份来源文案），筛选里仍归一类。
 */
export function sourceLabelKey(row: IssueListRow, tag: SourceTagKey): string {
  const pending = pendingSourceOf(row);
  const pendingKey = pending ? PENDING_SOURCE_LABEL_KEY[pending] : undefined;
  if (pendingKey) return pendingKey;
  if (tag === EXTERNAL_SOURCE_TAG && isExternalPlatformSource(row.source)) {
    return `${INTAKE_SOURCE_KEY_PREFIX}${row.source}`;
  }
  return `${S}.${tag}`;
}
