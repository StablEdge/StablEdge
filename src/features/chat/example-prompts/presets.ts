/**
 * 闲时预置（方案 §5）：8 条能和应用现有能力对上的话，按顺序挑出符合条件的，补满剩下的卡位。
 * 一律只填进输入框；原来的四条（待办清单、回复录用邮件、总结文章、解释 AI）已退役。
 */
import {
  AlarmClock,
  BookOpen,
  CalendarCheck,
  FilePen,
  History,
  ListChecks,
  ListOrdered,
  Presentation,
  type LucideIcon,
} from "../../../shared/ui/icons";

/** 「帮我整理最近的工作」：除这个对话外至少有这么多个历史对话。 */
export const PRESET_MIN_OTHER_THREADS = 3;
/** 「继续完善某文件」：这么多天内产出过文件。 */
export const PRESET_RECENT_ARTIFACT_DAYS = 3;
/** 「把我的待办排个优先级」：未结束的任务至少这么多件。 */
export const PRESET_MIN_OPEN_TASKS = 3;

/** 判断显示条件用到的数据，由 usePresetContext 从各 store 取。 */
export interface PresetContext {
  otherThreadCount: number;
  /** 最近几天产出的文件名；没有为 null。 */
  recentArtifactName: string | null;
  inLocalProject: boolean;
  openTaskCount: number;
}

export type PresetId =
  | "recentWork"
  | "newPpt"
  | "startProject"
  | "continueFile"
  | "projectDoc"
  | "prioritize"
  | "morningReminder"
  | "weeklyReport";

export interface ExamplePreset {
  id: PresetId;
  icon: LucideIcon;
  when: (ctx: PresetContext) => boolean;
}

const always = () => true;

export const EXAMPLE_PRESETS: readonly ExamplePreset[] = [
  {
    id: "recentWork",
    icon: History,
    when: (ctx) => ctx.otherThreadCount >= PRESET_MIN_OTHER_THREADS,
  },
  { id: "newPpt", icon: Presentation, when: always },
  { id: "startProject", icon: ListChecks, when: always },
  { id: "continueFile", icon: FilePen, when: (ctx) => ctx.recentArtifactName !== null },
  { id: "projectDoc", icon: BookOpen, when: (ctx) => ctx.inLocalProject },
  {
    id: "prioritize",
    icon: ListOrdered,
    when: (ctx) => ctx.openTaskCount >= PRESET_MIN_OPEN_TASKS,
  },
  { id: "morningReminder", icon: AlarmClock, when: always },
  { id: "weeklyReport", icon: CalendarCheck, when: always },
];

/** 卡片文字（短）和点了填进输入框的话（长）的 i18n 键。 */
export function presetLabelKey(id: PresetId): string {
  return `empty.preset.${id}.label`;
}

export function presetBodyKey(id: PresetId): string {
  return `empty.preset.${id}.body`;
}

/** 卡位上的稳定 id，藏卡记录也存这个。 */
export function presetCardId(id: PresetId): string {
  return `preset:${id}`;
}

/** 按顺序挑出符合条件的预置。 */
export function pickPresets(ctx: PresetContext): ExamplePreset[] {
  return EXAMPLE_PRESETS.filter((preset) => preset.when(ctx));
}
