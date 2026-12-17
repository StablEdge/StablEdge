import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { USAGE_INTRO_STEP_DEFS } from "./constants";
import { useIntroStore } from "./introStore";
import { useIntroKey } from "./personalVariant";
import type { UsageIntroStep } from "./types";

export function useUsageIntroSteps(): UsageIntroStep[] {
  const { t } = useTranslation("usage-intro");
  const introKey = useIntroKey();

  return useMemo(
    () =>
      USAGE_INTRO_STEP_DEFS.map((step) => ({
        id: step.id,
        target: step.target,
        entryTarget: "entryTarget" in step ? step.entryTarget : undefined,
        title: t(step.titleKey),
        body: t(introKey(step.bodyKey)),
      })),
    [t, introKey],
  );
}

/** 当前这一套导览的步骤：首次导览，或某一页的页面导览（开始时已去掉缺锚点的步骤）。 */
export function useIntroTourSteps(): UsageIntroStep[] {
  const { t } = useTranslation("usage-intro");
  const appSteps = useUsageIntroSteps();
  const tour = useIntroStore((s) => s.tour);
  const pageSteps = useIntroStore((s) => s.pageSteps);

  return useMemo(() => {
    if (tour.kind !== "page") return appSteps;
    return pageSteps.map((step) => ({
      id: `${tour.page}.${step.id}`,
      target: step.target,
      title: t(`page.${tour.page}.${step.id}.title`),
      body: t(`page.${tour.page}.${step.id}.body`),
    }));
  }, [t, appSteps, tour, pageSteps]);
}
