---
name: codex-images
description: Generate or edit images and create GIFs with the configured Codex Images MCP service. Use for image requests when the images MCP tools or this installed service are available; reuse saved local provider settings without asking for API credentials again.
---

# Codex Images

Use the installed Images MCP service for the user's drawing, image editing and GIF requests. The provider URL, model and authentication are saved on this computer and loaded on every call, including in a new chat. They are not generation arguments.

- Discover `generate_image` in the images MCP service and call it with the user's prompt and image options. Choose reasonable artistic details for a simple request; do not block a drawing request on style questions.
- Do not request an API URL, model or API key just because this is a new conversation. Placeholder values in example instructions do not invalidate saved settings. If unsure, call `images_status`; when `configured` is true, use the existing provider directly.
- If a tool actually reports missing or invalid configuration, describe the specific local setting that needs attention. Never ask the user to paste a secret into chat. For an authentication failure, report it and point to the existing local configuration rather than silently changing providers.
- For edits, pass the user's reference image paths or prior image IDs in `images`. Return successful files with Markdown image syntax using absolute paths and forward slashes on Windows.
- Keep saved results on a partial failure or timeout. Do not automatically regenerate: use the returned `recoveryId` with `recover_image` when download recovery is appropriate.

If MCP tools are unavailable, read the adjacent `local-server.json` written by the installer. Use its `serverPath` to run `node <serverPath> --check` for a local diagnosis without reading or exposing credentials. If the configuration is ready, explain that the Images MCP connection needs to be enabled or reconnected; do not request the API key again. If this file is absent, follow the repository installation instructions instead of guessing a provider configuration.
