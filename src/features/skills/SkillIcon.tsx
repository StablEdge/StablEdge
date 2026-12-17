import { useState } from "react";
import { Puzzle } from "../../shared/ui/icons";
import { selectIsDark, useThemeStore } from "../../stores/themeStore";
import { skillPresentationIcon, type SkillPresentation } from "./skillPresentation";

const SKILL_ICON_SIZE_PX = 20;
const SKILL_ICON_BOX_CLASS =
  "flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-card-control text-fg-muted";
const SKILL_ICON_IMG_CLASS = "h-5 w-5 object-contain";

type SkillIconProps = {
  presentation: SkillPresentation | undefined;
};

/**
 * 技能卡左侧图标：用 `<img>` 渲染 sidecar 净化后的 data URI（图片上下文不执行脚本），
 * 缺图标或图片解码失败时显示默认图标。
 */
export function SkillIcon({ presentation }: SkillIconProps) {
  const isDark = useThemeStore(selectIsDark);
  const src = skillPresentationIcon(presentation, isDark);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(src) && src !== failedSrc;

  return (
    <span className={SKILL_ICON_BOX_CLASS} data-testid="skill-icon">
      {showImage ? (
        <img
          src={src}
          alt=""
          aria-hidden="true"
          draggable={false}
          className={SKILL_ICON_IMG_CLASS}
          onError={() => setFailedSrc(src ?? null)}
        />
      ) : (
        <Puzzle size={SKILL_ICON_SIZE_PX} aria-hidden="true" data-testid="skill-icon-default" />
      )}
    </span>
  );
}
