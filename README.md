# MetaOnticVideo MCP

本地 stdio MCP 服务，提供视频分段制作、项目恢复、图片预览和高清生成，附 WorkBuddy 安装脚本与创作技能。

需要 Node.js 20+。多段合并和完整测试需要 PATH 中的 ffmpeg 与 ffprobe。

```sh
node mcp/metaontic-video-server.mjs --check
node --test tests/*.test.mjs
```

WorkBuddy 用户请查看[安装说明](INSTALL_SETTINGS.md)。其他本地客户端可执行 `node scripts/connector.mjs` 生成当前机器的 stdio 配置。

模型调用可能产生费用。审批参数由客户端传入，请只连接可信客户端并逐次核实费用。测试使用模拟模型接口。
