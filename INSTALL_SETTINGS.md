# 在 WorkBuddy 内打开视频设置

本包包含技能和内嵌设置页的 MCP 服务。只“上传技能”不会自动注册 MCP，需运行一次安装脚本。

## Mac 安装

1. 解压完整 ZIP 包到任意位置，保留全部文件。
2. 在终端运行（路径替换为解压后实际目录）：

   ```bash
   node "/解压目录/scripts/install-workbuddy.mjs"
   ```

脚本更新 `~/.workbuddy/skills/video-director`，合并注册 `~/.workbuddy/mcp.json` 中的 metaontic-video 服务。其他 MCP 服务保留，旧技能和原 MCP 配置备份至 `~/.workbuddy/metaontic-backups/`。不修改 API 密钥配置、模型或项目文件。

## Windows 安装

同一个包适用。在 PowerShell 运行：

```powershell
node "C:\解压目录\scripts\install-workbuddy.mjs"
```

需要已安装 Node.js 20+。本次没有 Windows 桌面实机验证。

## 打开与使用

1. 回到 WorkBuddy「专家·技能·连接器 → 连接器」，刷新或重新加载自定义连接器，启用 metaontic-video。
2. 新建会话，输入“打开视频设置”，让助手调用 `video_settings`，应在 WorkBuddy 内显示表单。
3. 填写 API 密钥、站点地址和模型，保存设置，再检查连接。API 密钥输入框留空会保留原值，不显示已保存的密钥；勾选清除后保存则删除文件中的密钥。
4. 环境变量优先于配置文件；环境变量控制的字段显示来源并禁止在表单覆盖。连接检查只读取 `/v1/models`，不生成视频、不查余额。列表可访问不代表一定可以生成视频。

设置保存在 `~/.metaontic-video/config.json`，可用 METAONTIC_VIDEO_CONFIG 指定。密钥不写入工作区项目、工具响应或网页源码，不在聊天中填写。

## 如果没有出现页面

先确认不是只安装了技能：连接器中必须能看到 metaontic-video 的 `video_settings` 工具。当前桌面版须支持 MCP Apps。工具仅返回文本而没有表单时，请记录 WorkBuddy 版本与提示；不要将普通 HTML 文件预览当作已加载的设置页，也不要默认打开外部浏览器。

若自定义连接器未自动读取本机配置，在连接器管理页打开自定义 MCP 配置，将安装后 `~/.workbuddy/mcp.json` 中 metaontic-video 对应条目合并进去（保留其他条目）。现有配置包含 JSON 注释时，安装脚本保守停止，不会覆盖原文件。

当前验证覆盖设置读写、模型列表检查、MCP 资源、界面模拟宿主及隔离目录安装；实际 WorkBuddy 桌面加载和真实渠道鉴权仍需安装后验证。

