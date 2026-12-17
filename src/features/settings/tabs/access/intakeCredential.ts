/**
 * 接单设置里「GitHub 凭据」一行的文案：按宿主算出的实际来源（`githubWritebackCredential`）显示
 * 「使用代码托管账号 xxx」/「代码托管账号的令牌缺失」/「还没有连接」。接单只认代码托管账号；
 * 宿主只给来源种类与 login，从不给令牌。
 */
import type { GithubCredentialView } from "../../../../generated/commands";
import {
  GITHUB_CREDENTIAL_KIND,
  INTAKE_SETTINGS_I18N_PREFIX,
} from "../../../issues/intake/constants";

const P = INTAKE_SETTINGS_I18N_PREFIX;

export interface IntakeCredentialLabel {
  key: string;
  params?: { login: string };
}

function withLogin(key: string, bareKey: string, login: string | null | undefined) {
  const name = login?.trim();
  return name ? { key, params: { login: name } } : { key: bareKey };
}

export function intakeCredentialLabel(view: GithubCredentialView): IntakeCredentialLabel {
  switch (view.kind) {
    case GITHUB_CREDENTIAL_KIND.FORGE:
      return withLogin(`${P}.credentialForge`, `${P}.credentialForgeBare`, view.login);
    case GITHUB_CREDENTIAL_KIND.UNKNOWN:
      return { key: `${P}.credentialUnknown` };
    case GITHUB_CREDENTIAL_KIND.NONE:
      // 账号还在、令牌没了：说清是令牌缺失，不说成「还没有连接」。
      if (view.forgeTokenMissing) return { key: `${P}.credentialForgeTokenMissing` };
      return { key: `${P}.githubCredentialMissing` };
  }
}

/** 保存后要不要提示去连接代码托管账号：只在确定没有可用凭据时（读不到时宁可不提示）。 */
export function intakeCredentialMissing(view: GithubCredentialView): boolean {
  return view.kind === GITHUB_CREDENTIAL_KIND.NONE;
}
