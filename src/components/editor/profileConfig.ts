import type { HomeWebsiteShortcut } from "./editorHomeTypes";

export const PROFILE_IDS = {
  GENERAL: "general",
  FRONTEND: "frontend",
  DESIGNER: "designer",
  DATA: "data",
  PLANNER: "planner",
} as const;

export type ProfileId = (typeof PROFILE_IDS)[keyof typeof PROFILE_IDS];

export interface HomeProfileDefinition {
  id: ProfileId;
  label: string;
  /** 画像默认固定站点种子。 */
  seedSites: HomeWebsiteShortcut[];
  /** 域名命中时提升 frecency 权重。 */
  boostDomains: string[];
  /** 是否混入全局常访统计补位。 */
  mixGlobalStats: boolean;
}

const frontendSeeds: HomeWebsiteShortcut[] = [
  { id: "github", title: "GitHub", url: "https://github.com" },
  { id: "npm", title: "npm", url: "https://www.npmjs.com" },
  { id: "mdn", title: "MDN", url: "https://developer.mozilla.org" },
  { id: "stackoverflow", title: "Stack Overflow", url: "https://stackoverflow.com" },
  { id: "tauri", title: "Tauri", url: "https://tauri.app" },
];

export const HOME_PROFILE_DEFINITIONS: HomeProfileDefinition[] = [
  {
    id: PROFILE_IDS.GENERAL,
    label: "通用",
    seedSites: frontendSeeds,
    boostDomains: [],
    mixGlobalStats: true,
  },
  {
    id: PROFILE_IDS.FRONTEND,
    label: "前端开发者",
    seedSites: frontendSeeds,
    boostDomains: [
      "github.com",
      "npmjs.com",
      "developer.mozilla.org",
      "stackoverflow.com",
      "tauri.app",
      "react.dev",
      "tailwindcss.com",
      "vercel.com",
    ],
    mixGlobalStats: true,
  },
  {
    id: PROFILE_IDS.DESIGNER,
    label: "设计师",
    seedSites: [
      { id: "figma", title: "Figma", url: "https://www.figma.com" },
      { id: "dribbble", title: "Dribbble", url: "https://dribbble.com" },
      { id: "behance", title: "Behance", url: "https://www.behance.net" },
      { id: "unsplash", title: "Unsplash", url: "https://unsplash.com" },
    ],
    boostDomains: ["figma.com", "dribbble.com", "behance.net", "unsplash.com", "canva.com"],
    mixGlobalStats: true,
  },
  {
    id: PROFILE_IDS.DATA,
    label: "数据工作者",
    seedSites: [
      { id: "kaggle", title: "Kaggle", url: "https://www.kaggle.com" },
      { id: "huggingface", title: "Hugging Face", url: "https://huggingface.co" },
      { id: "colab", title: "Google Colab", url: "https://colab.research.google.com" },
    ],
    boostDomains: ["kaggle.com", "huggingface.co", "colab.research.google.com", "observablehq.com"],
    mixGlobalStats: true,
  },
  {
    id: PROFILE_IDS.PLANNER,
    label: "策划",
    seedSites: [
      { id: "notion", title: "Notion", url: "https://www.notion.so" },
      { id: "miro", title: "Miro", url: "https://miro.com" },
      { id: "yuque", title: "语雀", url: "https://www.yuque.com" },
    ],
    boostDomains: ["notion.so", "miro.com", "yuque.com", "feishu.cn"],
    mixGlobalStats: true,
  },
];

export function profileDefinition(id: string): HomeProfileDefinition | undefined {
  return HOME_PROFILE_DEFINITIONS.find((p) => p.id === id);
}

export const DEFAULT_PROFILE_ID: ProfileId = PROFILE_IDS.FRONTEND;
