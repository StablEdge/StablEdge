# QQ Docs（StablEdge Plugin）

作者：**wuzejian**  
版本：`0.2.0`  
`schema_version: 3` Workspace 插件，对接腾讯文档 OpenAPI v2。

## 功能

- Host 托管 OAuth2 + PKCE（官方 GET `/oauth/v2/token`）
- OpenAPI 三元组鉴权：`Access-Token` / `Client-Id` / `Open-Id`
- 文件夹列表：`GET /openapi/drive/v2/folders/{folderID}`
- 关键字搜索：`GET /openapi/drive/v2/search`
- Keyring 会话、Token 自动刷新与分页加载；Worker/KV 不接触 Token 或 Client Secret
- Agent Skill 读写插件状态

## 开发命令

```powershell
cd stabledge_desktop
npm run plugin:validate -- ./plugin/com.stabledge.qqdocs
npm run plugin:pack -- ./plugin/com.stabledge.qqdocs
```

安装包：`dist/plugins/com.stabledge.qqdocs-0.2.0.seplugin`
