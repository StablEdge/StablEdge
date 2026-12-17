/**
 * 代码托管令牌变量 → 平台（L8）。必须和宿主 `src-tauri/src/cicd/token_env.rs` 的 `TOKEN_ENVS`
 * 保持同步：这些名字不会存成普通变量，宿主录入时直接校验并连成该平台的代码托管账号，
 * 所以密钥页添加前要先问用户。
 */
import type { ForgePlatform } from "../../../../generated/commands";

export const FORGE_TOKEN_ENVS: ReadonlyMap<string, ForgePlatform> = new Map([
  ["GH_TOKEN", "github"],
  ["GITLAB_TOKEN", "gitlab"],
]);

/** 变量名是代码托管令牌时返回对应平台，否则 `null`（名字按原样比较，调用方先转大写）。 */
export function forgeTokenPlatform(name: string): ForgePlatform | null {
  return FORGE_TOKEN_ENVS.get(name) ?? null;
}
