# Codex Images

[简体中文](README.md) | English

Generate images, edit reference images, create looping GIFs, and manage prompt recipes from a Codex conversation. This MCP server calls your configured OpenAI-compatible image provider, saves images locally, and returns them to the conversation.

**Configure once, draw in new chats.** After configuring the provider and installing the drawing guidance, start a new chat and request an image without entering the API URL or key again.

## Features

- Generate up to 4 images per request, or edit using up to 16 PNG, JPEG or WebP references.
- Create looping GIFs from sprite sheets with 4, 6, 9 or 16 frames.
- Search 191 built-in prompt recipes and save, update or import your own.
- Reuse generated images by their gallery ID or local file path.
- Reuse saved provider settings across chats, including the URL, model and authentication.
- Check the loaded server version, path and configured model without exposing secrets.
- Keep successful images when some downloads fail and recover downloads without generating again.

## Quick start

### 1. Clone

Requires **Node.js 22+**, Codex with MCP support, and access to an OpenAI-compatible image provider. The MCP server requires no npm dependencies.

```bash
git clone https://github.com/ankokucao/codex-images.git
cd codex-images
```

Keep the complete checkout: the server reads `codex/`, `lib/` and `recipes/`.

### 2. Configure your image provider

The default configuration is `~/.codex/dsh-images/config.json`. From the project directory, on Windows PowerShell:

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE/.codex/dsh-images"
Copy-Item codex/config.example.json "$env:USERPROFILE/.codex/dsh-images/config.json"
```

On macOS / Linux:

```bash
mkdir -p ~/.codex/dsh-images
cp codex/config.example.json ~/.codex/dsh-images/config.json
```

If the configuration already exists, edit it instead of overwriting it. Example using OpenAI; substitute your provider's supported address and model:

```json
{
  "baseURL": "https://api.openai.com/v1",
  "model": "gpt-image-2",
  "apiKeyEnv": "OPENAI_API_KEY",
  "size": "1024x1024",
  "quality": "auto",
  "editTransport": "auto",
  "timeoutMs": 180000,
  "lang": "en"
}
```

Set `OPENAI_API_KEY` in the environment used to launch Codex. Alternatively, set `apiKey` in the local configuration file; that stores the key as plain text, so do not commit or share the file. A GUI-launched Codex must inherit the environment variable. Restart Codex after changing environment variables.

Use an API base URL, optionally ending in `/v1`, rather than the full `/images/generations` or `/images/edits` endpoint. Model names come from your provider; the plugin does not switch models automatically.

### 3. Register with Codex

Add this to `~/.codex/config.toml`, replacing the example with the **absolute path** to your checkout:

```toml
[mcp_servers.images]
command = "node"
args = ["D:/codex-images/codex/mcp-server.mjs"]
tool_timeout_sec = 360
```

On macOS / Linux, use a path such as `/Users/yourname/codex-images/codex/mcp-server.mjs`. Use the absolute Node.js executable path if Codex cannot find `node`. Update an existing `[mcp_servers.images]` entry rather than adding a duplicate.

Reconnect MCP or restart Codex, then ask: **“Check the image plugin status, then draw a kitten.”** For a local check without contacting your provider:

```bash
node codex/mcp-server.mjs --check
```

Expect `configured: true`, the loaded directory, and the requested model. The current Codex MCP server version is `0.2.1`.

### 4. Reuse configuration in new chats

Run once from the project directory:

```bash
node codex/install-skill.mjs
```

This installs drawing guidance into `~/.codex/skills/codex-images/` (or under `CODEX_HOME` if set). It saves only the local server path and does not read or copy API credentials. Restart Codex to discover the guidance in new chats.

Provider settings persist on this computer across chats. Tool descriptions instruct Codex to use the configured service directly and check `images_status` before requesting setup. Only an actual missing or invalid configuration requires local attention. Never paste API keys into chat; placeholder credentials in examples do not invalidate saved settings.

To verify the installation:

1. Restart Codex to load the updated MCP server and drawing guidance.
2. Open a new chat and ask “Draw a kitten.”
3. Confirm that an image is returned using the saved configuration, without another API URL or key prompt.

This workflow has been manually verified on Windows with Codex. A new computer or deleted local configuration requires setup and installation again.

## Tools

| Tool | Purpose |
| --- | --- |
| `generate_image` | Generate from a prompt or recipe; use `images` for editing and `frames` for GIFs |
| `image_recipes` | Search, read, save, update, delete or import recipes, and list sources |
| `images_status` | Inspect version, paths, requested model and key presence locally |
| `recover_image` | Retry original downloads using a `recoveryId`, without generating again |

### Generation parameters

| Parameter | Meaning |
| --- | --- |
| `prompt` | Image description, or additional instructions for a recipe |
| `recipe` / `slots` | Recipe ref from search results and its template values |
| `size` / `quality` | Override defaults; supported values depend on your provider |
| `n` | Image count, 1–4 |
| `images` | Up to 16 image IDs or file paths; absolute paths recommended |
| `frames` / `frameMs` | GIF frame count and delay, 40–1000 ms per frame |
| `dryRun` | Preview without contacting the image provider; community recipes may still access the network |

References normally use multipart `/images/edits`. Set `editTransport` to `inline` for providers that accept images in the generation body, or `edits` to force multipart. `auto` chooses by provider hostname. Relative paths resolve against the MCP process's working directory.

GIFs use one generation request to draw a sprite sheet, then local frame cutting and encoding. Smooth motion depends on the model's consistency. Sprite sheets remain on disk; previous GIFs can be reused as reference inputs through their gallery IDs.

### Recipes and recovery

Ask Codex to “find product poster recipes” or “save this prompt as a recipe.” Supported recipe actions are `search`, `get`, `save`, `update`, `delete`, `import` and `sources`. Only your own recipes can be updated or deleted. Built-in recipes work offline. To disable community sources, write `{"urls": []}` to `recipes/sources.json` under the data directory.

Results include a **Recovery ID**. Ask Codex to call `recover_image` with `{"recoveryId": "the ID from the result"}` to retry original downloads. No generation request is sent. Expired download URLs may still fail; GIF recovery returns the original sprite sheet. Do not recover the same ID concurrently. A failed or timed-out generation may already have been charged, so inspect saved results before generating again.

## Configuration and data

Environment variables override corresponding settings: `DSH_IMAGES_BASE_URL`, `DSH_IMAGES_MODEL`, `DSH_IMAGES_API_KEY`, `DSH_IMAGES_SIZE`, `DSH_IMAGES_QUALITY`, `DSH_IMAGES_EDIT_TRANSPORT`, `DSH_IMAGES_TIMEOUT_MS`, `DSH_IMAGES_LANG`. Set `DSH_IMAGES_DIR` for another data directory or `DSH_IMAGES_CONFIG` for a specific configuration file.

Configuration files are reloaded on each call. Reconnect MCP or restart Codex after code or environment changes.

```text
~/.codex/dsh-images/
  config.json           provider settings
  index.json            local image index
  files/                images, GIFs and sprite sheets
  recovery/             download recovery records
  recipes/
    mine.json           saved recipes
    sources.json        community source settings
    covers/             custom recipe covers
    cache/              community indexes and covers
```

Input and downloaded images are limited to 50 MiB, JSON responses to 280 MiB, and output images to 32 Mi pixels. Recovery records may contain original images and signed URLs; do not publish them. Remove old records when no longer needed.

## Troubleshooting

| Issue | Check |
| --- | --- |
| Missing tools or old version | Reconnect MCP; inspect version and loaded path with `images_status` |
| New chats ask for credentials again | Run `node codex/install-skill.mjs`, restart Codex, and check for version `0.2.1` or later with `configured: true` |
| `configured: false` | Check the reported configuration path, JSON, `baseURL` and `model` |
| 401 / 403 | Check your local key and the environment inherited by Codex |
| Timeout or partial success | Keep saved images and try `recover_image` before generating again |
| GIF seams | Use fewer frames, simpler motion, or a model that draws consistent sprite sheets |
| No image rendered | Open the returned local path or ask Codex to display it with Markdown image syntax |

## Development

```bash
node --test test/codex-mcp.test.mjs test/codex-reliability.test.mjs
npm test
```

Focused tests use mock providers and temporary directories, without paid generation requests. The full suite includes upstream host compatibility tests; symlink tests may require additional permissions on Windows.

## Credits and license

Based on image generation, recipe and GIF implementations from [kadaliao/dsh-images](https://github.com/kadaliao/dsh-images), with Codex MCP integration and reliability improvements. Upstream compatibility code remains in the repository; the entry point documented here is `codex/mcp-server.mjs`.

See [LICENSE](LICENSE), [recipe credits](recipes/CREDITS.md), [recipe licenses](recipes/licenses/) and the Codex MCP changelogs for [0.2.1](codex/CHANGES-0.2.1.md) and [0.2.0](codex/CHANGES-0.2.0.md).
