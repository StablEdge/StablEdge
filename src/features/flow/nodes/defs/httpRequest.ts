import { defineNodeSpec } from "./nodeSpec";
import { port } from "./ports";

export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;
export const HTTP_BODY_TYPES = ["none", "json", "form", "raw"] as const;

export const httpRequestDef = defineNodeSpec({
  type: "http_request",
  label: "nodeType.http_request",
  category: "process",
  icon: "Globe",
  inputs: [port("trigger"), port("data", { required: false })],
  outputs: [port("body"), port("status_code"), port("headers")],
  configFields: {
    method: {
      kind: "enum",
      options: HTTP_METHODS,
      default: "GET",
      wireEnum: true,
    },
    url: { kind: "string", default: "" },
    headers: { kind: "record", default: {}, wireOptional: true },
    body_type: {
      kind: "enum",
      options: HTTP_BODY_TYPES,
      default: "none",
      wireKey: "bodyType",
      wireEnum: true,
    },
    body: { kind: "string", default: "", wireOptional: true },
    timeout_secs: {
      kind: "number",
      default: "",
      wireKey: "timeoutSecs",
      wireOptional: true,
      nullable: true,
      emptyAllowed: true,
    },
    retry_count: {
      kind: "number",
      default: 0,
      wireKey: "retryCount",
      wireOptional: true,
      nullable: true,
    },
  },
  maxExecutions: 20,
});
