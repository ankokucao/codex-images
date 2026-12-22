# Codex MCP 使用说明

安装、服务配置、Codex MCP 注册和工具用法已统一到项目首页：

- [简体中文](../README.md)
- [English](../README.en.md)
- [Codex MCP 0.2.0 更新记录](CHANGES-0.2.0.md)
- [Codex MCP 0.2.1 更新记录](CHANGES-0.2.1.md)

启动入口为本目录的 `mcp-server.mjs`，需要 Node.js 22 或更高版本，以及项目的 `lib/`、`recipes/` 目录。

在项目根目录执行本地状态检查：

```bash
node codex/mcp-server.mjs --check
```

当前工具：`generate_image`、`image_recipes`、`images_status`、`recover_image`。

新对话复用已有配置：在项目根目录运行 `node codex/install-skill.mjs`，然后重启 Codex。安装不会读取或复制 API 密钥。
