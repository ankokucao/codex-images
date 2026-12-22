# Codex Images

简体中文 | [English](README.en.md)

在 Codex 对话中生成图片、用参考图编辑图片、制作循环 GIF，并搜索和保存提示词模板。通过 MCP 调用你配置的 OpenAI 兼容图片服务，图片保存到本地并返回对话。

**配置一次，新对话直接画。** 完成图片服务配置和绘图指引安装后，新建对话即可提出绘图要求，无需重复填写 API 地址或密钥。

```text
画一只毛茸茸的小橘猫，温柔绘本风格，浅米色背景。
用刚才的小猫做参考，改成戴着围巾的冬日造型。
把它做成挥手的循环 GIF，4 帧，每帧 120 毫秒。
```

## 功能

- 文生图与参考图编辑：单次最多 4 张，支持最多 16 张 PNG、JPEG 或 WebP 参考图。
- 循环 GIF：从一张精灵图切帧合成，支持 4、6、9、16 帧。
- 提示词配方：191 个内置模板，可搜索、填空、保存、修改和导入。
- 本地保存：结果包含文件绝对路径和图片 ID，可用于后续编辑。
- 跨对话复用配置：新对话优先使用已保存的服务地址、模型和密钥。
- 状态诊断与失败恢复：查看加载版本，保留成功结果，单独恢复下载。

## 快速开始

### 1. 下载项目

需要 **Node.js 22 或更高版本**、支持 MCP 的 Codex，以及图片服务的地址、模型名称和密钥。MCP 服务运行不需要安装 npm 依赖。

```bash
git clone https://github.com/ankokucao/codex-images.git
cd codex-images
```

保留完整项目目录，服务会读取 `codex/`、`lib/` 和 `recipes/`。

### 2. 配置图片服务

默认配置文件为 `~/.codex/dsh-images/config.json`。Windows PowerShell 在项目目录执行：

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE/.codex/dsh-images"
Copy-Item codex/config.example.json "$env:USERPROFILE/.codex/dsh-images/config.json"
```

macOS / Linux：

```bash
mkdir -p ~/.codex/dsh-images
cp codex/config.example.json ~/.codex/dsh-images/config.json
```

已有配置时直接编辑原文件，避免覆盖。下面以 OpenAI 地址和模型为例，第三方服务请替换为其支持的地址和模型：

```json
{
  "baseURL": "https://api.openai.com/v1",
  "model": "gpt-image-2",
  "apiKeyEnv": "OPENAI_API_KEY",
  "size": "1024x1024",
  "quality": "auto",
  "editTransport": "auto",
  "timeoutMs": 180000,
  "lang": "zh"
}
```

将密钥设置到启动 Codex 的环境变量 `OPENAI_API_KEY` 中；也可在本机配置文件的 `apiKey` 字段填写密钥。使用该字段时密钥以明文保存在本机，请勿提交或分享配置文件。GUI 启动的 Codex 需要能继承对应环境变量；修改环境变量后重新启动 Codex。

`baseURL` 填 API 基础地址，可包含 `/v1`，不要填写完整的 `/images/generations` 或 `/images/edits` 地址。模型由你的服务决定，插件不会自动切换模型。

### 3. 接入 Codex

编辑 `~/.codex/config.toml`，加入以下配置。把示例路径替换为实际克隆位置的**绝对路径**，Windows 推荐使用正斜杠：

```toml
[mcp_servers.images]
command = "node"
args = ["D:/codex-images/codex/mcp-server.mjs"]
tool_timeout_sec = 360
```

macOS / Linux 的 `args` 示例为 `["/Users/yourname/codex-images/codex/mcp-server.mjs"]`。找不到 Node.js 时，把 `command` 换成可执行文件的绝对路径。已有 `[mcp_servers.images]` 时修改原配置，不要重复添加。

重新连接 MCP 或重启 Codex，然后说「检查图片插件状态，再画一只小猫」。也可以在项目目录做本地检查，不会调用图片服务：

```bash
node codex/mcp-server.mjs --check
```

输出应包含 `configured: true`、实际加载目录和请求模型。当前 Codex MCP 服务版本为 `0.2.1`。

### 4. 让新对话复用已配置的服务

在项目目录执行一次：

```bash
node codex/install-skill.mjs
```

它会把绘图指引安装到 `~/.codex/skills/codex-images/`（设置了 `CODEX_HOME` 时使用该目录），让新对话优先使用已配置的 Images MCP 服务。安装过程只保存服务脚本路径，不读取或复制 API 密钥。完成后重启 Codex，让新对话发现指引。

服务地址、模型和密钥是本机持久配置，不需要在每个对话中重复提供。工具说明也明确要求直接调用已配置的服务，只有状态或实际调用报告配置缺失、无效时才提示本机修复；不会要求在聊天中粘贴密钥。示例中的占位地址和密钥不代表本机配置失效。

安装完成后，可这样验收：

1. 重启 Codex，让 MCP 更新和绘图指引生效。
2. 新建一个对话，直接发送「画一只小猫」。
3. 确认使用已有配置生成并返回图片，没有再次询问 API 地址或密钥。

此流程已在 Windows Codex 环境中手动验证通过。更换电脑或清理本机配置后，需要重新完成配置和安装。

## 工具

| 工具 | 用途 |
| --- | --- |
| `generate_image` | 根据提示词或配方生成图片；传 `images` 编辑参考图，传 `frames` 生成 GIF |
| `image_recipes` | 搜索、读取、保存、更新、删除、导入配方，查看来源 |
| `images_status` | 检查版本、加载目录、配置位置、请求模型及密钥是否存在，不联网 |
| `recover_image` | 使用 `recoveryId` 恢复原始图片下载，不再调用生成接口 |

### 生成与编辑参数

| 参数 | 说明 |
| --- | --- |
| `prompt` | 画面描述；使用配方时作为额外要求 |
| `recipe` / `slots` | 搜索结果中的配方 ref，以及模板空格的值 |
| `size` / `quality` | 覆盖默认尺寸与质量，支持范围取决于图片服务 |
| `n` | 图片数量，1–4 |
| `images` | 参考图 ID 或文件路径，最多 16 张；推荐绝对路径 |
| `frames` / `frameMs` | GIF 帧数与每帧时长，时长范围 40–1000 毫秒 |
| `dryRun` | 设为 `true` 预览请求，不调用图片服务；社区配方查询仍可能访问网络 |

参考图默认使用 multipart `/images/edits`。部分服务需要生成请求体带图，可将 `editTransport` 设置为 `inline`；`edits` 固定使用编辑接口，`auto` 按供应商域名判断。相对路径以 MCP 进程工作目录为基准。

GIF 通过一次生图请求得到精灵图，再在本地切帧编码，流畅度取决于模型的帧间一致性。原始精灵图也会保存；先前生成的 GIF 可通过图片 ID 作为后续参考。

### 配方和恢复

直接告诉 Codex「搜索产品海报模板」或「保存这套提示词为配方」。`image_recipes` 支持 `search`、`get`、`save`、`update`、`delete`、`import`、`sources`；修改和删除仅适用于自己的配方。内置配方可离线使用。完全禁用社区来源时，在数据目录的 `recipes/sources.json` 写入 `{"urls": []}`。

生成结果会返回 `Recovery ID`。下载失败时，让 Codex 用该编号调用 `recover_image`，例如参数 `{"recoveryId": "生成结果中的恢复编号"}`。恢复只重试原始下载，不重新生图；临时链接过期仍可能失败。GIF 恢复为原始精灵图，不要同时恢复同一编号。服务端可能已经对失败或超时的生成请求计费，先检查现有结果再决定是否重新生成。

## 配置与本地数据

环境变量 `DSH_IMAGES_BASE_URL`、`DSH_IMAGES_MODEL`、`DSH_IMAGES_API_KEY`、`DSH_IMAGES_SIZE`、`DSH_IMAGES_QUALITY`、`DSH_IMAGES_EDIT_TRANSPORT`、`DSH_IMAGES_TIMEOUT_MS`、`DSH_IMAGES_LANG` 覆盖配置文件中的对应设置。`DSH_IMAGES_DIR` 修改数据目录，`DSH_IMAGES_CONFIG` 指定配置文件。

配置文件每次调用都会重读；修改环境变量或更新代码后需要重新连接 MCP 或重启 Codex。

```text
~/.codex/dsh-images/
  config.json           图片服务配置
  index.json            本地图片索引
  files/                图片、GIF 和精灵图
  recovery/             下载恢复记录
  recipes/
    mine.json           自己保存的配方
    sources.json        社区来源设置
    covers/             自定义配方封面
    cache/              社区索引和封面缓存
```

输入和下载图片上限为 50 MiB，响应 JSON 上限为 280 MiB，输出图片最多 32 Mi 像素。恢复记录可能包含原始图片和临时签名链接，请勿公开分享；不再需要时可以清理旧记录。

## 排错

| 问题 | 检查方式 |
| --- | --- |
| 工具未出现或仍是旧版本 | 重新连接 MCP，调用 `images_status` 核对版本和加载路径 |
| 新对话仍要求填写地址或密钥 | 执行 `node codex/install-skill.mjs` 后重启 Codex，检查版本为 `0.2.1` 或更新且 `configured: true` |
| `configured: false` | 按状态中的配置路径检查 JSON、`baseURL` 和 `model` |
| 401 / 403 | 检查本机密钥及启动 Codex 的环境变量 |
| 超时或部分成功 | 保留已有图片，先尝试 `recover_image`，避免自动重复生图 |
| GIF 有接缝 | 减少帧数或调整动作，尝试支持精灵图的模型 |
| 对话未显示图片 | 打开返回的本地路径，或让 Codex 使用 Markdown 图片语法展示 |

## 开发与测试

```bash
node --test test/codex-mcp.test.mjs test/codex-reliability.test.mjs
npm test
```

专项测试使用模拟服务和临时目录，不发起付费生图请求。完整测试还包含上游宿主兼容测试，其中符号链接测试在 Windows 上可能受系统权限限制。

## 来源与许可

本项目基于 [kadaliao/dsh-images](https://github.com/kadaliao/dsh-images) 的图片生成、配方与 GIF 实现，面向 Codex 提供 MCP 接入和稳定性改进。仓库保留上游兼容代码；这里描述的使用入口是 `codex/mcp-server.mjs`。

项目许可见 [LICENSE](LICENSE)。内置模板的来源、作者和许可见 [recipes/CREDITS.md](recipes/CREDITS.md) 与 [recipes/licenses/](recipes/licenses/)。更新记录见 [0.2.1](codex/CHANGES-0.2.1.md) 和 [0.2.0](codex/CHANGES-0.2.0.md)。
