# Obsidian Notes（StablEdge Plugin）

作者：**wuzejian**  
版本：`0.2.1`  
`schema_version: 3` Workspace 插件，视觉语言对齐 Obsidian 官方 CSS 变量。

## 功能

- Obsidian 风格双栏笔记（列表 + Markdown）
- **Markdown 渲染**：编辑 / 分栏 / 预览三模式（GFM：标题、列表、代码块、表格等）
- 明暗主题
- **导入原始 Obsidian vault**：用户选择库文件夹，读取 `.md`（跳过 `.obsidian` / `.trash` / `.git`）
- Agent Skill 读写已导入/新建笔记

## 导入说明

导入通过插件内目录选择器完成（用户显式授权），不申请 Host `fs.source.read`。  
同一 `sourcePath` 已存在则跳过，避免重复导入。

## 开发命令

```powershell
cd stabledge_desktop
npm run plugin:validate -- ./plugin/com.stabledge.obsidian-notes
npm run plugin:pack -- ./plugin/com.stabledge.obsidian-notes
```

安装包：`dist/plugins/com.stabledge.obsidian-notes-0.2.1.seplugin`
