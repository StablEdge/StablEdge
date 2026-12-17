# legacy v2 插件夹具

`plugin/examples/` 下的 idea-board、task-board、workspace-example 在 2026-11-23 升到 schema v3（加图标、加 Linux 平台、官方重签）。升级前的 v2 包原样冻结在这里，清单、payload 和官方签名一字不改，用来保住 v2 的回归覆盖：

- `src-tauri/src/plugin/installer_tests.rs`：`packaged_examples_verify` 做解析、文件哈希和官方验签；`legacy_v2_fixtures_stay_schema_v2` 防止有人把夹具也升成 v3。
- `scripts/plugin-manifest-signing-payload.test.mjs`：用 legacy 字段顺序计算签名载荷，再用官方公钥验签。
- `scripts/plugin-ui-signing-fixtures.mjs`：生成 `ui_signing_v2.json` 时以 workspace-example 为基底。

不要重签，也不要改这里的文件；改了任何一个字节，上面的验签都会失败。
