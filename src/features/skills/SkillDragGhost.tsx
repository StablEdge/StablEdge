import type { TFunction } from "i18next";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { SKILL_DRAG_GHOST_CLASS, SKILL_DRAG_GHOST_OFFSET } from "./skillBundleConstants";
import { useSkillDragStore, type SkillDropAction } from "./skillDrop";

interface SkillDragGhostProps {
  nameOf: (skillUuid: string) => string;
}

function verdictOf(action: SkillDropAction, t: TFunction): string {
  switch (action.kind) {
    case "create":
      return t("bundle.drop.create");
    case "add":
      return t("bundle.drop.add", { name: action.bundle.name });
    case "remove":
      return t("bundle.drop.remove");
    default:
      return t("bundle.drop.idle");
  }
}

/** 拖动中跟着指针走的小标签：拖的是谁（多选时「+N」），松手会发生什么。 */
export function SkillDragGhost({ nameOf }: SkillDragGhostProps) {
  const { t } = useTranslation("skills");
  const drag = useSkillDragStore((s) => s.drag);
  if (!drag) return null;
  const [first, ...rest] = drag.skillUuids;
  const actionable = drag.action.kind !== "none";
  return createPortal(
    <div
      className={SKILL_DRAG_GHOST_CLASS}
      style={{ left: drag.x + SKILL_DRAG_GHOST_OFFSET, top: drag.y + SKILL_DRAG_GHOST_OFFSET }}
      data-testid="skill-drag-ghost"
    >
      <p className="truncate text-body font-medium text-fg">
        {nameOf(first)}
        {rest.length > 0 && ` ${t("bundle.more", { count: rest.length })}`}
      </p>
      <p className={`text-caption ${actionable ? "text-brand" : "text-fg-subtle"}`}>
        {verdictOf(drag.action, t)}
      </p>
    </div>,
    document.body,
  );
}
