/**
 * UB 公开协议正文（登录页「我已阅读并同意」里的三份协议）。
 *
 * `GET /agreements?enabled=true&code=<code>` 不需要登录；与登录 / 列企业同一个 UB
 * 源（`apiClient.baseUrl`），沿用 `apiClient.get` 的统一网络边界，不另开 fetch。
 * 返回 `{code, message, data: {items: AgreementItem[]}}`，字段与 userfronted
 * `src/api/agreements/index.ts` 的 `AgreementItem` 同形。
 */
import { apiClient } from "./client";
import { unwrapEnvelope } from "./auth/userBackend";

export const AGREEMENTS_PATH = "/agreements";

/** UB `system_agreements.code`。 */
export const AGREEMENT_CODE = {
  USER_AGREEMENT: "user_agreement",
  PRIVACY_POLICY: "privacy_policy",
  AI_CONTENT_POLICY: "ai_content_policy",
  /** 个人充值前勾选同意的《充值说明》（充值悬浮窗用，不在登录页）。 */
  RECHARGE_TERMS: "recharge_terms",
} as const;
export type AgreementCode = (typeof AGREEMENT_CODE)[keyof typeof AGREEMENT_CODE];

export interface AgreementDocument {
  code: string;
  title: string;
  /** Markdown 正文。 */
  content: string;
  version: number | null;
}

const HTTP_OK = 200;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseAgreement(value: unknown): AgreementDocument | null {
  const record = asRecord(value);
  if (!record) return null;
  return {
    code: typeof record.code === "string" ? record.code : "",
    title: typeof record.title === "string" ? record.title : "",
    content: typeof record.content === "string" ? record.content : "",
    version: typeof record.version === "number" ? record.version : null,
  };
}

/** 构造查询路径；code 经编码，避免任意值拼坏查询串。 */
export function agreementQueryPath(code: AgreementCode): string {
  const query = new URLSearchParams({ enabled: "true", code });
  return `${AGREEMENTS_PATH}?${query.toString()}`;
}

/** 取一份已启用协议；服务端没有该 code 或正文为空时返回 `null`（调用方展示空态）。 */
export async function fetchAgreement(code: AgreementCode): Promise<AgreementDocument | null> {
  const envelope = await apiClient.get<unknown>(agreementQueryPath(code));
  const data = asRecord(unwrapEnvelope<unknown>(HTTP_OK, envelope));
  const items = Array.isArray(data?.items) ? data.items : [];
  const documents = items
    .map(parseAgreement)
    .filter((item): item is AgreementDocument => item !== null);
  const match = documents.find((item) => item.code === code) ?? documents[0] ?? null;
  return match && match.content.trim() ? match : null;
}
