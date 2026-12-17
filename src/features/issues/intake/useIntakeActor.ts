/**
 * 发起人名字与组织：显示名 → GitHub login → 同事目录（按 user_uuid 匹配）→ 兜底文案。
 *
 * 只有同事来源的 actor 是 UB 的 user_uuid，才去同事目录查；目录按关键词搜索，先用宿主给的
 * 显示名做关键词，再按 uuid 精确匹配，查不到就保持兜底，绝不显示裸 id。结果按 uuid 缓存在
 * 模块里，同一个人在列表与详情只查一次；登出后缓存不影响显示（查不到会回到兜底文案）。
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  colleagueDisplayName,
  type ColleagueBrief,
} from "../../../components/Chat/colleagueMentions";
import {
  lookupColleague,
  resetColleagueDirectory,
} from "../../../components/Chat/colleagueDirectory";
import { ISSUE_I18N_NS } from "../constants";
import { COLLEAGUE_SOURCE } from "./constants";
import { intakeActorLabel, type IntakeActorFields } from "./intakeLogic";

export interface IntakeActorView {
  name: string;
  /** 组织（部门）；只在同事目录查到时才有。 */
  org: string | null;
}

/** 测试用：清掉同事目录缓存（缓存在 colleagueDirectory，与审批详情共用）。 */
export function resetIntakeActorDirectory(): void {
  resetColleagueDirectory();
}

/** 有目录记录时：名字优先用宿主显示名，没有就用目录里的名字；组织取部门。 */
export function intakeActorView(
  item: IntakeActorFields,
  t: (key: string, options?: Record<string, string>) => string,
  colleague: ColleagueBrief | null,
): IntakeActorView {
  const display = item.actorDisplay?.trim();
  if (!colleague) return { name: intakeActorLabel(item, t), org: null };
  return {
    name: display || colleagueDisplayName(colleague),
    org: colleague.department_name?.trim() || null,
  };
}

export function useIntakeActor(item: IntakeActorFields): IntakeActorView {
  const { t } = useTranslation(ISSUE_I18N_NS);
  const uuid = item.source === COLLEAGUE_SOURCE ? item.actor.trim() : "";
  const keyword = item.actorDisplay?.trim() ?? "";
  const [found, setFound] = useState<{ uuid: string; colleague: ColleagueBrief } | null>(null);

  useEffect(() => {
    if (!uuid) return;
    let alive = true;
    void lookupColleague(uuid, keyword).then((colleague) => {
      if (alive && colleague) setFound({ uuid, colleague });
    });
    return () => {
      alive = false;
    };
  }, [uuid, keyword]);

  const colleague = found && found.uuid === uuid ? found.colleague : null;
  return intakeActorView(item, t, colleague);
}
