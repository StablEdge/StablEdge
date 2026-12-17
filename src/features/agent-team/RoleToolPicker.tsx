import { useTranslation } from "react-i18next";
import { useToolLabel } from "../../entities/tool-label";
import { MEMBER_FIXED_TOOLS, ROLE_CAPABILITY, ROLE_TOOLS_READONLY_SUBSET } from "./constants";
import { ImportMissingNotice } from "./ImportMissingNotice";
import { groupRoleTools } from "./roleToolGroups";
import { capabilityTools, useTeamLibraryStore } from "./teamLibraryStore";
import type { RoleCapability } from "./types";

const CHIP_CLASS = "rounded-full border px-2.5 py-1 text-micro transition-colors";
const CHIP_ON_CLASS = "border-brand-500 bg-brand-500/10 text-brand-500";
const CHIP_OFF_CLASS = "border-line text-fg-subtle hover:bg-surface-hover";
const CHIP_UNAVAILABLE_CLASS =
  "cursor-not-allowed border-line text-fg-subtle line-through opacity-40";

/** 角色的工具勾选：范围是可操作档位的全部工具，当前档位不允许的置灰。 */
export function RoleToolPicker({
  roleId = "",
  capability,
  tools,
  onChange,
}: {
  /** 已保存角色的 id，用来显示导入时缺失的能力；新角色为空。 */
  roleId?: string;
  capability: RoleCapability;
  tools: string[];
  onChange: (tools: string[]) => void;
}) {
  const { t } = useTranslation("pages");
  const toolName = useToolLabel();
  const policy = useTeamLibraryStore((state) => state.policy);
  const allowed = capabilityTools(policy, capability);
  const every = [...new Set([...capabilityTools(policy, ROLE_CAPABILITY.OPERABLE), ...allowed])];
  const readonly = capability === ROLE_CAPABILITY.READONLY;
  const toggle = (tool: string) =>
    onChange(tools.includes(tool) ? tools.filter((item) => item !== tool) : [...tools, tool]);
  const label = (tool: string) => {
    const name = toolName(tool) || tool;
    return readonly && ROLE_TOOLS_READONLY_SUBSET.has(tool)
      ? `${name} · ${t("agentTeam.roles.toolReadonly")}`
      : name;
  };

  return (
    <div className="space-y-3">
      {roleId && <ImportMissingNotice roleId={roleId} />}
      {groupRoleTools(every).map((group) => {
        const selectable = group.tools.filter((tool) => allowed.includes(tool));
        const full = selectable.length > 0 && selectable.every((tool) => tools.includes(tool));
        const toggleGroup = () =>
          onChange(
            full
              ? tools.filter((tool) => !selectable.includes(tool))
              : [...tools, ...selectable.filter((tool) => !tools.includes(tool))],
          );
        return (
          <div key={group.key}>
            <div className="mb-1.5 flex items-center justify-between text-caption text-fg-muted">
              <span>{t(`agentTeam.toolGroup.${group.key}`)}</span>
              {selectable.length > 0 && (
                <button
                  type="button"
                  onClick={toggleGroup}
                  className="text-micro text-brand-500 hover:underline"
                >
                  {full ? t("agentTeam.roles.clearAll") : t("agentTeam.roles.selectAll")}
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {group.tools.map((tool) => {
                const available = allowed.includes(tool);
                const state = !available
                  ? CHIP_UNAVAILABLE_CLASS
                  : tools.includes(tool)
                    ? CHIP_ON_CLASS
                    : CHIP_OFF_CLASS;
                return (
                  <button
                    key={tool}
                    type="button"
                    title={tool}
                    disabled={!available}
                    aria-pressed={available && tools.includes(tool)}
                    onClick={() => toggle(tool)}
                    className={`${CHIP_CLASS} ${state}`}
                  >
                    {label(tool)}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
      <div>
        <div className="mb-1.5 text-caption text-fg-muted">{t("agentTeam.roles.fixedTools")}</div>
        <div className="flex flex-wrap gap-1.5">
          {MEMBER_FIXED_TOOLS.map((tool) => (
            <span
              key={tool}
              title={tool}
              className={`${CHIP_CLASS} border-line bg-surface-hover text-fg-secondary`}
            >
              {toolName(tool) || tool}
            </span>
          ))}
        </div>
      </div>
      <p className="rounded-lg border border-dashed border-line px-3 py-2 text-micro text-fg-muted">
        {t("agentTeam.roles.toolsNote")}
      </p>
    </div>
  );
}
