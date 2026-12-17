/**
 * 启用前确认：节点摘要（含节点级权限预声明）、调度说明、接下来 N 次触发时间。
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { taskNodeLabel } from "../graphAdapter";
import type { TaskDefinition } from "../types";
import { graphPermissions, summarizeGraph } from "./catalog";
import { PREVIEW_TRIGGER_COUNT, TEMPLATE_PERMISSION_LABEL_KEYS } from "./constants";
import { nextTriggers } from "./scheduleRule";
import { scheduleText } from "./scheduleText";
import { TEMPLATE_SECTION_TITLE_CLASS } from "./uiConstants";

export function TemplateConfirm({ definition }: { definition: TaskDefinition }) {
  const { t, i18n } = useTranslation("tasks");
  const nodes = summarizeGraph(definition.graph);
  const permissions = graphPermissions(definition.graph);
  const schedule = definition.schedule;
  const triggers = useMemo(
    () => (schedule ? nextTriggers(schedule, Date.now(), PREVIEW_TRIGGER_COUNT) : []),
    [schedule],
  );
  const permissionLabel = (code: string) =>
    TEMPLATE_PERMISSION_LABEL_KEYS[code] ? t(TEMPLATE_PERMISSION_LABEL_KEYS[code]) : code;
  const dateFormat = useMemo(() => {
    const options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };
    try {
      return new Intl.DateTimeFormat(i18n.language, { ...options, timeZone: schedule?.timezone });
    } catch {
      return new Intl.DateTimeFormat(i18n.language, options);
    }
  }, [i18n.language, schedule?.timezone]);

  return (
    <div className="flex flex-col gap-4">
      <section>
        <p className={TEMPLATE_SECTION_TITLE_CLASS}>{t("template.confirm.nodes")}</p>
        <ol className="flex flex-col gap-1 text-body text-fg">
          {nodes.map((node, index) => (
            <li key={node.id} className="flex flex-wrap items-baseline gap-2">
              <span>{`${index + 1}. ${taskNodeLabel(node.type)}`}</span>
              {node.permissions.length > 0 && (
                <span className="text-caption text-fg-muted">
                  {node.permissions.map(permissionLabel).join(t("template.confirm.listSeparator"))}
                </span>
              )}
            </li>
          ))}
        </ol>
      </section>
      <section>
        <p className={TEMPLATE_SECTION_TITLE_CLASS}>{t("template.confirm.permissions")}</p>
        <p className="text-body text-fg">
          {permissions.map(permissionLabel).join(t("template.confirm.listSeparator"))}
        </p>
      </section>
      <section>
        <p className={TEMPLATE_SECTION_TITLE_CLASS}>
          {t("template.confirm.schedule", {
            schedule: scheduleText(t, schedule?.kind ?? null, schedule?.expr ?? ""),
          })}
        </p>
        <p className={TEMPLATE_SECTION_TITLE_CLASS}>
          {t("template.confirm.nextTriggers", { count: PREVIEW_TRIGGER_COUNT })}
        </p>
        <ul className="flex flex-col gap-0.5 text-body text-fg">
          {triggers.map((ms) => (
            <li key={ms}>{dateFormat.format(new Date(ms))}</li>
          ))}
        </ul>
      </section>
      <InlineAlert tone="info">
        <span>{t("template.localOnly")}</span>
      </InlineAlert>
    </div>
  );
}
