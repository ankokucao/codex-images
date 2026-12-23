$ErrorActionPreference = 'Stop'
$root = 'C:\Users\wesker\.codex'
$cfgPath = Join-Path $root 'dsh-images\config.json'
$c = Get-Content -LiteralPath $cfgPath -Raw | ConvertFrom-Json
$c.baseURL = 'http://192.168.66.200:3425/v1'
if ($c.apiKeyEnv -and $c.apiKeyEnv -notmatch '^[A-Z_][A-Z0-9_]*$') {
    $c.apiKey = $c.apiKeyEnv
    $c.apiKeyEnv = ''
}
$c | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $cfgPath -Encoding UTF8
$node = 'C:\Users\wesker\AppData\Local\OpenAI\Codex\runtimes\cua_node\1d3d9fff885f2c87\bin\node.exe'
& $node 'D:\codex-images\codex\install-skill.mjs' | Out-File -LiteralPath (Join-Path $root 'dsh-images\install-skill.out') -Encoding UTF8
$toml = Join-Path $root 'config.toml'
$text = Get-Content -LiteralPath $toml -Raw
if ($text -notmatch '\[mcp_servers\.images\]') {
    $block = "`n[mcp_servers.images]`ncommand = `"C:/Users/wesker/AppData/Local/OpenAI/Codex/runtimes/cua_node/1d3d9fff885f2c87/bin/node.exe`"`nargs = [`"D:/codex-images/codex/mcp-server.mjs`"]`ntool_timeout_sec = 360`n"
    Add-Content -LiteralPath $toml -Value $block -Encoding UTF8
}
Write-Host '安装完成，请完全重启 Codex。' -ForegroundColor Green
Read-Host '按回车关闭'

