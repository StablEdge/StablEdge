import { existsSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { katexWoff2Only } from "./scripts/vite-katex-woff2-only.mjs";

const host = process.env.TAURI_DEV_HOST;
// 其他形态的 dev（如 npm run dev:me）用另一个端口，才能与团队版 dev 同时运行。
const devPort = Number(process.env.STABLEDGE_DEV_PORT) || 1430;
// StablEdge Me：团队版专有模块表（src/flavor/team<区>.ts）换成同名 .me 空实现，被剥目录不进 me 档的包
// （约定见 src/flavor/teamTables.types.ts）。
// 名单须与 export/me-strip.list 的 [replace] 一致（check-me-flavor 核对）。
const ME_TEAM_TABLES = [
  "teamBilling",
  "teamQuota",
  "teamPluginAccount",
  "teamMessages",
  "teamPhoneColleague",
  "teamSkills",
  "teamSkillUi",
  "teamAccountMenu",
  "teamAuth",
  "teamAuthPages",
  "teamLoginParts",
  "teamShare",
  "teamShareViews",
];
const isMeBuild = process.env.VITE_STABLEDGE_FLAVOR === "me";
// 公开导出树里 [replace] 已把 .me 的内容写进同名文件、.me 文件本身不在，这时不需要别名。
const hasMeSource = (rel: string) => existsSync(new URL(rel, import.meta.url));
const meTableAliases = hasMeSource("./src/flavor/teamBilling.me.ts")
  ? [{ find: new RegExp(`^(.*/flavor/(?:${ME_TEAM_TABLES.join("|")}))$`), replacement: "$1.me" }]
  : [];
// 服务器注册表同样换成 .me 空实现：me 档的包里不带团队版的服务器表和解密密钥。
const meRegistryAliases = hasMeSource("./src/api/auth/serverRegistry.me.ts")
  ? [{ find: /^(.*\/api\/auth\/serverRegistry|\.\/serverRegistry)$/, replacement: "$1.me" }]
  : [];
// 准入快照（store 与接口）同样换成 .me：Me 没有账号、准入和额度。
const meEntitlementAliases = hasMeSource("./src/stores/enterpriseEntitlementStore.me.ts")
  ? [{ find: /^(.*\/)?(enterpriseEntitlementStore|api\/entitlement)$/, replacement: "$&.me" }]
  : [];
const flavorAliases = isMeBuild
  ? [...meTableAliases, ...meRegistryAliases, ...meEntitlementAliases]
  : [];

export default defineConfig(async () => ({
  plugins: [react(), katexWoff2Only()],
  resolve: { alias: flavorAliases },
  clearScreen: false,
  server: {
    port: devPort,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: {
      // 测试文件不进应用包：dev 运行中合入 / 修改 *.test.* / *.spec.* 会让 Vite 整页重载，
      // 前端在 beforeunload 里中止正在跑的 agent 流。只影响 dev 服务器，不影响 vitest 与构建。
      ignored: [
        "**/src-tauri/**",
        "**/python/**",
        "**/office-worker/**",
        "**/*.test.*",
        "**/*.spec.*",
      ],
    },
  },
}));
