import { describe, expect, it } from "vitest";
import { ISSUE_SYNC_ROUTE_BUILTIN } from "./constants";
import { feishuInfo, githubInfo } from "./issueSyncTestFixtures";
import {
  keptMirrors,
  routeOptions,
  routesOfValue,
  routeStateOf,
  soleDisconnected,
  suggestedRoutes,
  valueOfConnected,
  valueOfRoutes,
} from "./syncRouteLogic";

const MIRROR = { platform: "github", target: "acme/app", externalId: "12", url: "u" };

describe("syncRouteLogic", () => {
  it("lists enabled platforms with their bound target and greys out the rest", () => {
    const options = routeOptions([
      githubInfo({ binding: { enabled: true } }),
      feishuInfo({ binding: null }),
      feishuInfo({ platform: "stabledge" }),
    ]);
    expect(options).toEqual([
      { value: "github:acme/app", platform: "github", target: "acme/app", enabled: true },
      { value: "feishu_project", platform: "feishu_project", target: "", enabled: false },
    ]);
    expect(routeOptions([githubInfo({ available: false })])).toEqual([]);
    expect(routeOptions(null)).toEqual([]);
  });

  it("maps between radio values and routes; unusable picks fall back to builtin", () => {
    const options = routeOptions([githubInfo({ binding: { enabled: true } }), feishuInfo()]);
    expect(valueOfRoutes([])).toBe(ISSUE_SYNC_ROUTE_BUILTIN);
    expect(valueOfRoutes([{ platform: "github", target: "acme/app" }])).toBe("github:acme/app");
    expect(routesOfValue("github:acme/app", options)).toEqual([
      { platform: "github", target: "acme/app" },
    ]);
    expect(routesOfValue(ISSUE_SYNC_ROUTE_BUILTIN, options)).toEqual([]);
    expect(routesOfValue("feishu_project", options)).toEqual([]);
  });

  it("keeps the current remote object only when switching away from it", () => {
    expect(keptMirrors([MIRROR], "github:acme/app", ISSUE_SYNC_ROUTE_BUILTIN)).toEqual([MIRROR]);
    expect(keptMirrors([MIRROR], "github:acme/app", "github:acme/app")).toEqual([]);
    expect(keptMirrors([MIRROR], ISSUE_SYNC_ROUTE_BUILTIN, "github:acme/app")).toEqual([]);
  });

  it("picks the option a finished connect wizard just enabled, and nothing else", () => {
    const options = routeOptions([githubInfo({ binding: { enabled: true } }), feishuInfo()]);
    expect(valueOfConnected(options, "github", "acme/app")).toBe("github:acme/app");
    expect(valueOfConnected(options, "github", " acme/app ")).toBe("github:acme/app");
    // 启用的不是这个目标、平台没启用成：不替用户选。
    expect(valueOfConnected(options, "github", "acme/other")).toBeNull();
    expect(valueOfConnected(options, "feishu_project", "space")).toBeNull();
    expect(valueOfConnected([], "github", "acme/app")).toBeNull();
  });

  it("names the platform for the single connect link only when exactly one is missing", () => {
    const github = githubInfo({ binding: { enabled: true } });
    expect(soleDisconnected(routeOptions([github, feishuInfo({ binding: null })]))).toBe(
      "feishu_project",
    );
    expect(
      soleDisconnected(
        routeOptions([githubInfo({ binding: null }), feishuInfo({ binding: null })]),
      ),
    ).toBeNull();
    expect(soleDisconnected(routeOptions([github]))).toBeNull();
  });

  it("reads host payloads defensively", () => {
    expect(
      routeStateOf({ routes: [{ platform: "github", target: "a/b" }, 1], mirrors: [MIRROR, {}] }),
    ).toEqual({ routes: [{ platform: "github", target: "a/b" }], mirrors: [MIRROR] });
    expect(routeStateOf(null)).toEqual({ routes: [], mirrors: [] });
    expect(suggestedRoutes({ syncRoutes: [{ platform: "github", target: "a/b" }] })).toEqual([
      { platform: "github", target: "a/b" },
    ]);
    expect(suggestedRoutes({})).toEqual([]);
    expect(suggestedRoutes(null)).toEqual([]);
  });
});
