/**
 * 从失败响应里榨出一条能给人看的错误文案。
 *
 * 后端两种壳都要认（`{error}` 与 `{message}`）；都不匹配时回落纯文本，且只在文本
 * 足够短的时候用——长文本大概率是网关的 HTML 错误页，糊到界面上不如只报状态码。
 * DAB 二期稳定错误是 FastAPI `{detail:{code,message,quota}}`，走结构化 `DabHttpError`。
 */
import { DabHttpError, parseDabDetailEnvelope } from "../../entities/errors";

export async function parseDabFailureResponse(resp: Response): Promise<DabHttpError | null> {
  const body = await resp
    .clone()
    .json()
    .catch(() => null);
  const parsed = parseDabDetailEnvelope(body);
  return parsed ? new DabHttpError(resp.status, parsed) : null;
}

export async function extractHttpFailure(resp: Response): Promise<Error> {
  const structured = await parseDabFailureResponse(resp);
  if (structured) return structured;
  try {
    const body = await resp.clone().json();
    const parsed = parseDabDetailEnvelope(body);
    if (typeof body?.detail === "string" && body.detail) {
      return new Error(`${body.detail} (HTTP ${resp.status})`);
    }
    if (parsed?.message) {
      return new Error(`${parsed.message} (HTTP ${resp.status})`);
    }
    if (body?.error) {
      const nested =
        typeof body.error === "string"
          ? body.error
          : body.error && typeof body.error === "object" && typeof body.error.message === "string"
            ? body.error.message
            : "";
      if (nested) return new Error(`${nested} (HTTP ${resp.status})`);
    }
    if (body?.message) return new Error(`${body.message} (HTTP ${resp.status})`);
  } catch {
    try {
      const text = await resp.clone().text();
      if (text && text.length < 300) return new Error(`${text} (HTTP ${resp.status})`);
    } catch {
      /* noop */
    }
  }
  return new Error(`HTTP ${resp.status}`);
}
