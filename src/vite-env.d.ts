/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 构建形态（me 分支专有）：`me` = StablEdge Me，不注入 = 团队版。见 `src/platform/buildFlavor.ts`。 */
  readonly VITE_STABLEDGE_FLAVOR?: string;
}
