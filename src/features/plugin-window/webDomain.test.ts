import { describe, expect, it } from "vitest";
import { registrableDomain, splitWebHost } from "./webDomain";

describe("registrableDomain", () => {
  it("takes eTLD+1 with single-label and multi-label suffixes", () => {
    expect(registrableDomain("docs.example.com")).toBe("example.com");
    expect(registrableDomain("a.b.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("user.github.io")).toBe("user.github.io");
  });

  it("returns null for public suffixes themselves", () => {
    expect(registrableDomain("com")).toBeNull();
    expect(registrableDomain("co.uk")).toBeNull();
    expect(registrableDomain("github.io")).toBeNull();
  });

  it("keeps IP literals and punycode as-is", () => {
    expect(registrableDomain("93.184.216.34")).toBe("93.184.216.34");
    expect(registrableDomain("[2001:db8::1]")).toBe("[2001:db8::1]");
    expect(registrableDomain("www.xn--fiqs8s.cn")).toBe("xn--fiqs8s.cn");
  });
});

describe("splitWebHost", () => {
  it("splits prefix, registrable domain and port", () => {
    expect(splitWebHost("Login.Example.com:8443")).toEqual({
      prefix: "login.",
      registrable: "example.com",
      port: ":8443",
    });
  });

  it("highlights a lookalike subdomain's real registrable domain", () => {
    expect(splitWebHost("example.com.evil.net").registrable).toBe("evil.net");
  });

  it("falls back to the whole host when it has no registrable domain", () => {
    expect(splitWebHost("example.com")).toEqual({
      prefix: "",
      registrable: "example.com",
      port: "",
    });
    expect(splitWebHost("[::1]:9000")).toEqual({ prefix: "", registrable: "[::1]", port: ":9000" });
  });
});
