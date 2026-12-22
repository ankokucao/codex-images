# 在 Codex 里用这个插件

本目录把插件从 DSH 宿主搬到 Codex 能直接用的形态：一个走 stdio 的 **MCP 服务器**，提供绘图、配方、状态检查和下载恢复：

| 工具 | 在 DSH 里 | 在 Codex 里 |
| --- | --- | --- |
| `generate_image` | 宿主工具 | MCP 工具，同名同参数 |
| `image_recipes` | 宿主工具 | MCP 工具，同名动作（`search` / `get` / `save` / `update` / `delete` / `import` / `sources`） |
| `images_status` | — | 本地检查版本、实际加载路径和请求模型，不联网、不返回密钥或自定义请求头 |
| `recover_image` | — | 根据 `recoveryId` 恢复原始图片下载，不重新生成；GIF 恢复为原始精灵图 |

它 **零依赖**，复用仓库里原来的 `lib/`（请求体、解析、PNG/JPEG/WebP 探测、GIF 合成）和 `recipes/`（内置配方），所以行为与 DSH 版一致：同样的提示词拼装、输入图走 `images/edits`（或用生成体带图）、`frames` 出 GIF、配方库可搜索可保存。

**搬不过来的部分**（DSH 宿主/网页端能力，不是 MCP 能提供的）：Images 面板与画廊浏览、设置页、价格估算展示、把图片写回会话附件、按会话目录另存。Codex 里图片会存进数据目录，并在结果里给出绝对路径，模型和终端都能继续引用。

## 1. 前置

- Node.js 22 以上（用到内置 `fetch`、`FormData`、`AbortSignal.any`；仓库 CI 用 22）。
- **保持 `codex/` 目录在仓库里运行**：服务器要读取 `../lib/*.mjs` 和 `../recipes/`，不要单独拷走这一个文件。
- 一个 OpenAI 兼容的图片接口（`POST {baseURL}/images/generations`，输入图时还会用 `{baseURL}/images/edits`）。

## 2. 配置

默认数据目录是 `~/.codex/dsh-images`（Windows：`C:\Users\<你>\.codex\dsh-images`），图片、配方、配置都在这里。把示例复制过去再改：

```bash
mkdir -p ~/.codex/dsh-images
cp codex/config.example.json ~/.codex/dsh-images/config.json
```

PowerShell：

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.codex\dsh-images"
Copy-Item codex\config.example.json "$env:USERPROFILE\.codex\dsh-images\config.json"
```

```json
{
  "baseURL": "https://api.openai.com/v1",
  "model": "gpt-image-1",
  "apiKeyEnv": "OPENAI_API_KEY",
  "size": "1024x1024",
  "quality": "auto",
  "editTransport": "auto",
  "timeoutMs": 180000,
  "lang": "en"
}
```

| 字段 | 含义 |
| --- | --- |
| `baseURL` | 必填。服务根地址；以 `/v1` 结尾或裸域名都行（会自动补 `/v1`）。 |
| `model` | 必填。图片模型名，例如 `gpt-image-1`。 |
| `apiKey` / `apiKeyEnv` | 密钥：填了 `apiKey` 就用它，否则读 `apiKeyEnv` 指向的环境变量（默认 `OPENAI_API_KEY`）。 |
| `headers` | 额外请求头（自建网关常用）。 |
| `size` | 默认尺寸：`1024x1024`、`1536x1024`、`1024x1536`，也可 `auto`。 |
| `quality` | 默认质量（模型支持时），默认 `auto` 表示不带。 |
| `editTransport` | 输入图怎么发：`auto`（按域名判断）、`edits`（multipart 编辑）、`inline`（生成体带图）。 |
| `timeoutMs` | 单次生成超时，默认 180 秒，上限 600 秒。 |
| `lang` | 配方标题/摘要取 `zh` 还是 `en`，默认 `en`。 |

环境变量覆盖（优先级高于配置文件）：`DSH_IMAGES_BASE_URL`、`DSH_IMAGES_MODEL`、`DSH_IMAGES_API_KEY`、`DSH_IMAGES_SIZE`、`DSH_IMAGES_QUALITY`、`DSH_IMAGES_EDIT_TRANSPORT`、`DSH_IMAGES_TIMEOUT_MS`、`DSH_IMAGES_LANG`；`DSH_IMAGES_DIR` 换数据目录，`DSH_IMAGES_CONFIG` 换配置文件路径。

诊断时先跑：

```bash
node codex/mcp-server.mjs --check   # 打印生效配置，密钥显示为 ***
```

## 3. 接进 Codex

编辑 `~/.codex/config.toml`（Windows：`C:\Users\<你>\.codex\config.toml`），加一段：

```toml
[mcp_servers.images]
command = "node"
args = ["D:/dsh-images-main/codex/mcp-server.mjs"]
env = { OPENAI_API_KEY = "sk-..." }
```

- 路径用**绝对路径**（Windows 建议正斜杠）。
- 密钥也可以不写在 `env` 里，改为在启动 Codex 的终端里 `export OPENAI_API_KEY=…`（Windows：`setx OPENAI_API_KEY "…"` 后重开终端），因为服务器会继承环境变量。
- 如果你的 Codex 版本带 `startup_timeout_sec` / `tool_timeout_sec`，可把工具超时调大（生成一张图常要几十秒）：`tool_timeout_sec = 300`。
- 部分版本提供 `codex mcp add`，等价命令是 `codex mcp add images -- node D:/dsh-images-main/codex/mcp-server.mjs`；以 `codex mcp --help` 的实际用法为准。
- 改完重启 Codex；`/mcp`（或等价命令）里应能看到 `images` 和两个工具。

其它 MCP 客户端（Claude Desktop、自家 Agent 运行时等）用同一条命令 `node <绝对路径>/codex/mcp-server.mjs` 注册即可，环境变量同上。

## 4. 用法

直接用自然语言要求画图，模型会调 `generate_image`：

- 「画一只在雨里等公交的橘猫，赛博朋克霓虹，竖版」→ 模型写提示词、选 `size`。
- 「用内置配方里那张“产品图”风格，画我的咖啡杯」→ 先 `image_recipes search`，再带 `recipe` + `slots`。
- 「让它动起来，4 帧」→ `frames: 4`，出 GIF（`frameMs` 控速）。
- 「用上一张图做参考，换成夜景」→ 把上一条结果里的 `id` 或路径放进 `images`。

结果长这样：一行说明（模型、尺寸、配方），每个文件一行 `路径 — id …`，随后是图片内容本身。**记住 id**：后续调用可以把 id 当输入图，也可以问「刚才那张图在哪」——路径是绝对路径，永远可用。

### `generate_image` 参数

| 参数 | 说明 |
| --- | --- |
| `prompt` | 画面描述；有 `recipe` 时可留空（配方自带提示词，`prompt` 作补充）。 |
| `recipe` | 配方 ref，如 `builtin:…`、`mine:…`、`community:…`。 |
| `slots` | 配方空格的值，按名字填。 |
| `size` / `quality` | 覆盖配方或默认值。 |
| `n` | 一次几张，1–4。 |
| `frames` / `frameMs` | 出 GIF：帧数（4/6/9/16 最稳）与每帧毫秒。 |
| `images` | 输入图：先前结果的 id，或文件路径（绝对、`~/…`、或相对工作目录），最多 16 张，PNG/JPEG/WebP。 |

### `image_recipes` 动作

| 动作 | 作用 |
| --- | --- |
| `search` | `query`、`category`、`limit` 搜配方，返回 ref、标题、摘要、空格、参数。 |
| `get` | 按 `ref` 读完整配方与 `dshimg1.…` 分享码。 |
| `save` | 存一个新配方（`recipe` 对象）。 |
| `update` | 改自己的配方（`ref` + 要改的字段）。 |
| `delete` | 删自己的配方（`ref`）。 |
| `import` | 粘贴 `dshimg1.…` 码或配方 JSON 导入。 |
| `sources` | 看配方来源（内置、我的、社区仓库）。 |

社区配方来自网络；离线或拉取失败时只用内置和「我的」，不影响出图。想完全离线（搜索也不等社区源），写入
`<数据目录>/recipes/sources.json`：

```json
{ "urls": [] }
```

## 5. 数据与排错

```
~/.codex/dsh-images/
  config.json        # 你的配置
  index.json         # 画廊索引（每次生成追加）
  files/             # 生成的图片、GIF、GIF 的雪碧图 *-sheet.png
  mine.json          # 你保存的配方
  covers/            # 配方封面
  cache/             # 社区配方源的缓存
```

- **报「provider is not configured」**：`config.json` 不在默认位置，或 `model`/`baseURL` 没填。用 `--check` 看实际路径。
- **401/403**：密钥没生效。确认 `apiKeyEnv` 指向的变量在**启动 Codex 的同一环境**里存在（GUI 启动的 Codex 可能不继承你 shell 里的 `export`）。
- **改配置不生效**：服务器每次调用都重读配置文件；但环境变量是进程启动时定的，改了环境变量要重启 Codex / MCP 进程。
- **GIF 有接缝**：模型没严格按帧网格画。换 `gpt-image` 系模型，或减少帧数，或改用 `n` 出几张再挑。模型不在已知能保持网格的名单里时，结果会带 `gifUnverified` 提示。
- **Codex 看不到图**：部分客户端不渲染 MCP 的图片内容，但文件路径仍然有效——可以直接在对话里引用该路径，或让 Codex 读它。

## 6. 测试

不花钱的端到端测试：本地起一个假的 OpenAI 兼容服务，跑真实的 MCP 握手、生成、落盘、配方增删查、GIF 合成。

```bash
node --test test/codex-mcp.test.mjs
```

## 7. 和 DSH 版的关系

- 共用 `lib/` 与 `recipes/`：修一次逻辑，两边同时生效（`index.js` 是 DSH 宿主半边，`codex/mcp-server.mjs` 是 Codex 半边）。
- 不共用数据：DSH 版存在 Harness 的插件数据目录，Codex 版存在 `~/.codex/dsh-images`。想搬配方，用 `image_recipes get` 拿 `dshimg1.…` 码，在另一边 `import`。
- 权限模型不同：Codex 版靠 MCP 配置与文件系统权限，不经过 DSH 的设置面板。
