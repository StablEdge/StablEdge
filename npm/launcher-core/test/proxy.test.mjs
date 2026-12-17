import assert from "node:assert/strict";
import { test } from "node:test";

import { matchesNoProxy, parseNoProxy, parseProxy, proxyFor, redact } from "../lib/proxy.mjs";

const target = (url) => new URL(url);

test("parseNoProxy splits on commas and spaces and lowercases", () => {
  assert.deepEqual(parseNoProxy(" Example.COM, .corp.test  *.Int.test,host:8443 [::1]:443 "), [
    { host: "example.com", port: null },
    { host: "corp.test", port: null },
    { host: "int.test", port: null },
    { host: "host", port: 8443 },
    { host: "::1", port: 443 },
  ]);
  assert.deepEqual(parseNoProxy(""), []);
  assert.deepEqual(parseNoProxy(undefined), []);
});

test("a lone * bypasses everything", () => {
  assert.equal(matchesNoProxy("anything.test", 443, parseNoProxy("*")), true);
  assert.equal(matchesNoProxy("anything.test", 443, parseNoProxy("foo.test, *")), true);
});

test("domain entries match the domain and its subdomains, in any case", () => {
  for (const value of ["example.com", ".example.com", "*.example.com", "EXAMPLE.com"]) {
    const entries = parseNoProxy(value);
    assert.equal(matchesNoProxy("example.com", 443, entries), true, value);
    assert.equal(matchesNoProxy("API.Example.Com", 443, entries), true, value);
    assert.equal(matchesNoProxy("example.com.", 443, entries), true, value);
    assert.equal(matchesNoProxy("notexample.com", 443, entries), false, value);
    assert.equal(matchesNoProxy("example.org", 443, entries), false, value);
  }
});

test("an entry with a port only matches that port", () => {
  const entries = parseNoProxy("example.com:8443");
  assert.equal(matchesNoProxy("example.com", 8443, entries), true);
  assert.equal(matchesNoProxy("example.com", 443, entries), false);
  assert.equal(matchesNoProxy("example.com", "8443", entries), true);
});

test("IP and IPv6 entries match exactly", () => {
  assert.equal(matchesNoProxy("10.0.0.5", 443, parseNoProxy("10.0.0.5")), true);
  assert.equal(matchesNoProxy("10.0.0.50", 443, parseNoProxy("10.0.0.5")), false);
  assert.equal(matchesNoProxy("[::1]", 443, parseNoProxy("::1")), true);
  assert.equal(matchesNoProxy("::1", 443, parseNoProxy("[::1]:443")), true);
});

test("proxyFor reads HTTPS_PROXY / https_proxy and honours NO_PROXY / no_proxy", () => {
  const url = target("https://dab.example.test/api");
  assert.equal(proxyFor(url, {}), null);
  assert.deepEqual(proxyFor(url, { HTTPS_PROXY: "http://proxy.local:3128" }), {
    hostname: "proxy.local",
    port: 3128,
    auth: null,
  });
  assert.equal(proxyFor(url, { https_proxy: "proxy.local:8080" }).port, 8080);
  assert.equal(proxyFor(url, { HTTPS_PROXY: "proxy.local", NO_PROXY: ".example.test" }), null);
  assert.equal(
    proxyFor(url, { HTTPS_PROXY: "proxy.local", no_proxy: "dab.example.test:443" }),
    null,
  );
  assert.notEqual(
    proxyFor(url, { HTTPS_PROXY: "proxy.local", NO_PROXY: "dab.example.test:8443" }),
    null,
  );
});

test("plain http targets never use the proxy", () => {
  assert.equal(proxyFor(target("http://dev.example.test"), { HTTPS_PROXY: "proxy.local" }), null);
});

test("proxy credentials are decoded; default proxy port is 80", () => {
  const proxy = parseProxy("http://us%40er:p%3Ass@proxy.local");
  assert.equal(proxy.auth, "us@er:p:ss");
  assert.equal(proxy.port, 80);
});

test("non-http proxies are rejected with the proxy message, credentials redacted", () => {
  assert.throws(
    () => parseProxy("https://user:secret@proxy.local:443"),
    (error) => error.key === "proxyUnsupported" && !String(error.params.proxy).includes("secret"),
  );
  assert.equal(redact("http://user:secret@proxy.local:3128"), "http://proxy.local:3128");
});
