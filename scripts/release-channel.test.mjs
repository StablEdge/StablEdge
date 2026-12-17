import assert from "node:assert/strict";
import test from "node:test";

import {
  BUILD_CHANNEL,
  BUILD_CHANNEL_ENV,
  BuildChannelError,
  DEFAULT_BUILD_CHANNEL,
  resolveBuildChannel,
  resolvePackagingChannel,
} from "./release-channel.mjs";

const INVALID_CHANNEL = "relase";

test("未设置渠道时日常检查按 dev 处理", () => {
  assert.equal(DEFAULT_BUILD_CHANNEL, BUILD_CHANNEL.DEV);
  assert.equal(resolveBuildChannel({}), BUILD_CHANNEL.DEV);
  assert.equal(resolveBuildChannel({ [BUILD_CHANNEL_ENV]: "" }), BUILD_CHANNEL.DEV);
});

test("release / internal 原样识别", () => {
  assert.equal(
    resolveBuildChannel({ [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.RELEASE }),
    BUILD_CHANNEL.RELEASE,
  );
  assert.equal(
    resolveBuildChannel({ [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.INTERNAL }),
    BUILD_CHANNEL.INTERNAL,
  );
});

test("me 渠道可识别，但 release.mjs 正式打包不接受（Me 走 build-me.mjs）", () => {
  assert.equal(resolveBuildChannel({ [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.ME }), BUILD_CHANNEL.ME);
  assert.throws(
    () => resolvePackagingChannel({ [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.ME }, { dryRun: false }),
    BuildChannelError,
  );
});

test("非法渠道值报错，不回落成 dev", () => {
  assert.throws(
    () => resolveBuildChannel({ [BUILD_CHANNEL_ENV]: INVALID_CHANNEL }),
    BuildChannelError,
  );
});

test("release.mjs 正式打包：未设置渠道 fail-closed", () => {
  assert.throws(() => resolvePackagingChannel({}, { dryRun: false }), BuildChannelError);
});

test("release.mjs 正式打包：显式 dev 也拒绝", () => {
  assert.throws(
    () => resolvePackagingChannel({ [BUILD_CHANNEL_ENV]: BUILD_CHANNEL.DEV }, { dryRun: false }),
    BuildChannelError,
  );
});

test("release.mjs 正式打包：非法值拒绝", () => {
  assert.throws(
    () => resolvePackagingChannel({ [BUILD_CHANNEL_ENV]: INVALID_CHANNEL }, { dryRun: false }),
    BuildChannelError,
  );
});

test("release.mjs 正式打包：release / internal 放行", () => {
  for (const ch of [BUILD_CHANNEL.RELEASE, BUILD_CHANNEL.INTERNAL]) {
    assert.equal(resolvePackagingChannel({ [BUILD_CHANNEL_ENV]: ch }, { dryRun: false }), ch);
  }
});

test("release.mjs dry-run：未设置按 dev，非法值仍报错", () => {
  assert.equal(resolvePackagingChannel({}, { dryRun: true }), BUILD_CHANNEL.DEV);
  assert.throws(
    () => resolvePackagingChannel({ [BUILD_CHANNEL_ENV]: INVALID_CHANNEL }, { dryRun: true }),
    BuildChannelError,
  );
});
