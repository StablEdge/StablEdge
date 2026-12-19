import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { restrictDistribution, verifyDistribution } from "./pkg-macos-distribution.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 0.3.6 arm 包（StablEdge_0.3.6_aarch64.pkg）里 productbuild --synthesize 生成的原样 Distribution。
const SYNTHESIZED = `<?xml version="1.0" encoding="utf-8" standalone="yes"?>
<installer-gui-script minSpecVersion="1">
    <pkg-ref id="com.agent-desktop.app">
        <bundle-version>
            <bundle CFBundleShortVersionString="0.3.6" CFBundleVersion="0.3.6" id="com.agent-desktop.app" path="StablEdge.app"/>
        </bundle-version>
    </pkg-ref>
    <options customize="never" require-scripts="false" hostArchitectures="x86_64,arm64"/>
    <choices-outline>
        <line choice="default">
            <line choice="com.agent-desktop.app"/>
        </line>
    </choices-outline>
    <choice id="default"/>
    <choice id="com.agent-desktop.app" visible="false">
        <pkg-ref id="com.agent-desktop.app"/>
    </choice>
    <pkg-ref id="com.agent-desktop.app" version="0.3.6" onConclusion="none">component.pkg</pkg-ref>
</installer-gui-script>
`;

describe("restrictDistribution", () => {
  for (const arch of ["arm64", "x86_64"]) {
    it(`把默认的 x86_64,arm64 收成单一 ${arch}，并加最低系统版本`, () => {
      const out = restrictDistribution(SYNTHESIZED, {
        hostArchitectures: arch,
        minOsVersion: "12.0",
      });
      assert.equal(
        verifyDistribution(out, { hostArchitectures: arch, minOsVersion: "12.0" }),
        null,
      );
      assert.match(
        out,
        new RegExp(
          `<options customize="never" require-scripts="false" hostArchitectures="${arch}"/>`,
        ),
      );
      assert.match(
        out,
        /<installer-gui-script minSpecVersion="1">\n {4}<allowed-os-versions>\n {8}<os-version min="12.0"\/>/,
      );
      // 其余结构原样保留。
      assert.ok(out.includes('<pkg-ref id="com.agent-desktop.app" version="0.3.6"'));
      assert.ok(out.includes("component.pkg</pkg-ref>"));
    });
  }

  it("options 没写 hostArchitectures 时补上；没有 options 时新建", () => {
    const noAttr = SYNTHESIZED.replace(' hostArchitectures="x86_64,arm64"', "");
    const a = restrictDistribution(noAttr, { hostArchitectures: "x86_64", minOsVersion: "12.0" });
    assert.match(
      a,
      /<options customize="never" require-scripts="false" hostArchitectures="x86_64"\/>/,
    );

    const noOptions = SYNTHESIZED.replace(/\s*<options[^>]*\/>/, "");
    const b = restrictDistribution(noOptions, { hostArchitectures: "arm64", minOsVersion: "12.0" });
    assert.equal(verifyDistribution(b, { hostArchitectures: "arm64", minOsVersion: "12.0" }), null);
  });

  it("重复执行幂等（已有 allowed-os-versions 被替换而不是叠加）", () => {
    const opts = { hostArchitectures: "arm64", minOsVersion: "12.0" };
    const once = restrictDistribution(SYNTHESIZED, opts);
    assert.equal(restrictDistribution(once, opts), once);
  });

  it("非法输入报错", () => {
    assert.throws(() =>
      restrictDistribution("<foo/>", { hostArchitectures: "arm64", minOsVersion: "12.0" }),
    );
    assert.throws(() =>
      restrictDistribution(SYNTHESIZED, { hostArchitectures: 'arm64" x="', minOsVersion: "12.0" }),
    );
    assert.throws(() =>
      restrictDistribution(SYNTHESIZED, { hostArchitectures: "arm64", minOsVersion: "12" + "<" }),
    );
  });

  it("verifyDistribution 能识别未改写的默认双架构", () => {
    assert.match(
      verifyDistribution(SYNTHESIZED, { hostArchitectures: "arm64", minOsVersion: "12.0" }),
      /hostArchitectures/,
    );
  });
});

describe("最低系统版本单一来源", () => {
  it("tauri.macos.conf.json 的 minimumSystemVersion 为 12.0（PKG 的 allowed-os-versions 从这里读）", () => {
    const conf = JSON.parse(
      fs.readFileSync(path.join(ROOT, "src-tauri", "tauri.macos.conf.json"), "utf-8"),
    );
    assert.equal(conf.bundle.macOS.minimumSystemVersion, "12.0");
  });
});
