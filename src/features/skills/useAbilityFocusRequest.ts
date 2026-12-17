import { useEffect } from "react";
import type { SkillInfo } from "../../components/Skills/skillTypes";
import {
  useAbilityFocusRequestStore,
  type AbilityFocusKind,
} from "../../stores/abilityFocusRequestStore";
import { useAbilityHighlightStore } from "../../stores/abilityHighlightStore";
import { usePackFocusStore } from "../abilities/power-pack/packRules";
import type { AbilityDomain } from "./AbilityCenterNavigation";

const FOCUS_DOMAIN: Record<AbilityFocusKind, AbilityDomain> = {
  skill: "skills",
  plugin: "plugins",
  cli: "cli",
  pack: "packs",
  all: "all",
};

interface AbilityFocusOptions {
  skills: readonly SkillInfo[];
  /** 技能清单首读完成前不接手技能请求，否则会因"找不到"而丢掉详情弹窗。 */
  skillsLoaded: boolean;
  /** 切到「已装载」对应能力域；技能命中时一并给出要打开详情的那一条。 */
  onFocus: (domain: AbilityDomain, skill: SkillInfo | null) => void;
}

/**
 * 接手顶部搜索投递过来的定位请求：落到「已装载」对应能力域，给目标卡片打上高亮光圈，
 * 技能再直接打开详情。目标已被卸载时仍落到对应域，让用户看到它确实不在了。
 */
export function useAbilityFocusRequest({ skills, skillsLoaded, onFocus }: AbilityFocusOptions) {
  const request = useAbilityFocusRequestStore((state) => state.request);
  const clearRequest = useAbilityFocusRequestStore((state) => state.clearRequest);

  useEffect(() => {
    if (!request) return;
    if (request.kind === "skill" && !skillsLoaded) return;
    const skill =
      request.kind === "skill" ? (skills.find((item) => item.name === request.id) ?? null) : null;
    onFocus(FOCUS_DOMAIN[request.kind], skill);
    // 高亮光圈只有技能 / 插件卡片有，功力包卡片走自己的定位；CLI 与「全部」只落到对应能力域。
    if (request.id && (request.kind === "skill" || request.kind === "plugin")) {
      useAbilityHighlightStore.getState().mark(request.kind, request.id);
    }
    if (request.id && request.kind === "pack") usePackFocusStore.getState().focus(request.id);
    clearRequest();
  }, [clearRequest, onFocus, request, skills, skillsLoaded]);
}
