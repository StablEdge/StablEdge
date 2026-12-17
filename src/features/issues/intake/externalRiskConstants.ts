/**
 * 外部人员执行风险提示（Q308 后续）：公开仓库里任何人都能提 issue，本人接入后 Agent 在本机按本人
 * 权限执行命令。档位 LocalEdit 拦得住提交 / 推送 / 外发，拦不住一次性 shell 命令；beta 先只提示。
 */

/** 设置页仓库设为「公开」时的提示（`settings` 命名空间）。 */
export const EXTERNAL_RISK_REPO_KEY = "issueIntake.externalRisk.repo";
/** 待接入是外部人员时、接入按钮附近的提示（`pages` 命名空间）。 */
export const EXTERNAL_RISK_ACCEPT_KEY = "issues.intake.externalRisk.accept";

/**
 * Q308 备用：用户不接受外部来源在本机执行命令时，beta 改为 false 隐藏。
 * false 时设置页不渲染仓库「公开 / 私有」切换与上面的提示；只影响前端，不改宿主行为
 * （已存的 `repoAccess` 原样保留，宿主照旧按它判定）。
 * 口径：这个开关只隐藏前端入口。真要改成 false 启用备选方案时，宿主必须同时把所有仓库按私有
 * 判定（例如 `public_gate` 的 `public_repo()` 读同一个开关，或读取设置时降级）；否则已设成公开的
 * 仓库仍按公开判定，而用户已没有入口改回私有。见 Q315 备选方案说明。
 */
export const INTAKE_PUBLIC_REPO_ENABLED: boolean = true;

export const EXTERNAL_RISK_REPO_TEST_ID = "intake-external-risk-repo";
export const EXTERNAL_RISK_ACCEPT_TEST_ID = "intake-external-risk-accept";
