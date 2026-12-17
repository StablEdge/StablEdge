import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import { logger } from "../../platform/log";
import { SidecarNotReadyError } from "../../platform/sidecar";
import {
  fetchSkillPresentations,
  skillPresentationKey,
  type SkillPresentationMap,
} from "./skillPresentation";

const EMPTY: SkillPresentationMap = new Map();

/**
 * 按当前界面语言拉取技能展示元数据。失败（sidecar 未就绪、接口异常）时返回空表，
 * 卡片回退到 `name` / `description` 与默认图标——展示元数据永远不能挡住技能列表。
 */
export function useSkillPresentations(
  skills: readonly Pick<SkillInfo, "name" | "dir_hash">[],
): SkillPresentationMap {
  const { i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const refreshKey = skillPresentationKey(skills);
  const [presentations, setPresentations] = useState<SkillPresentationMap>(EMPTY);

  useEffect(() => {
    if (!refreshKey) return;
    let cancelled = false;
    fetchSkillPresentations(locale)
      .then((next) => {
        if (!cancelled) setPresentations(next);
      })
      .catch((e: unknown) => {
        if (!(e instanceof SidecarNotReadyError)) logger.warn("load skill presentation failed:", e);
      });
    return () => {
      cancelled = true;
    };
  }, [locale, refreshKey]);

  return presentations;
}
