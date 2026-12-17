import {
  Brain,
  FilePen,
  Globe,
  MessageCircleQuestion,
  PackagePlus,
  Puzzle,
  ShieldCheck,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from "../../../shared/ui/icons";
import type { CardTimeoutCategory } from "../../../entities/chat/cardTimeouts";

/** 每个限时类别的图标与文案键（`chat` 命名空间）。 */
export const CARD_TIMEOUT_META: Record<
  CardTimeoutCategory,
  { icon: LucideIcon; labelKey: string }
> = {
  file_edit: { icon: FilePen, labelKey: "cardTimeout.category.fileEdit" },
  shell: { icon: SquareTerminal, labelKey: "cardTimeout.category.shell" },
  skill_script: { icon: Puzzle, labelKey: "cardTimeout.category.skillScript" },
  install: { icon: PackagePlus, labelKey: "cardTimeout.category.install" },
  memory: { icon: Brain, labelKey: "cardTimeout.category.memory" },
  rule_proposal: { icon: ShieldCheck, labelKey: "cardTimeout.category.ruleProposal" },
  browser: { icon: Globe, labelKey: "cardTimeout.category.browser" },
  ask_user: { icon: MessageCircleQuestion, labelKey: "cardTimeout.category.askUser" },
  other: { icon: Wrench, labelKey: "cardTimeout.category.other" },
};
