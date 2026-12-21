# Registers Jarvis's tools (mcp-external.mjs) as the MCP server "jarvis" for Claude Code and Codex, user scope.
# Idempotent: skips a CLI where "jarvis" is already there. Backs up ~/.claude.json and ~/.codex/config.toml first.
# Then turn on Jarvis › Général › Autorisations › « Laisser Codex et Claude Code utiliser mes outils ».
$ErrorActionPreference = 'Stop'
$jarvis = Join-Path $env:LOCALAPPDATA 'Jarvis'
$node = Join-Path $jarvis 'jarvis-node.exe'
$relay = Join-Path $jarvis 'sidecar\mcp-external.mjs'
if (-not (Test-Path $relay)) { throw "Introuvable : $relay (réinstalle une version de Jarvis qui le contient)" }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
function Backup-File($f) { if (Test-Path $f) { Copy-Item $f "$f.bak-$stamp"; "Sauvegarde : $f.bak-$stamp" } }

if (Get-Command claude -ErrorAction SilentlyContinue) {
  claude mcp get jarvis *> $null
  if ($LASTEXITCODE -eq 0) { 'Claude Code : jarvis déjà présent' }
  else { Backup-File (Join-Path $HOME '.claude.json'); claude mcp add --scope user jarvis -- $node $relay }
} else { 'Claude Code introuvable' }

if (Get-Command codex -ErrorAction SilentlyContinue) {
  codex mcp get jarvis *> $null
  if ($LASTEXITCODE -eq 0) { 'Codex : jarvis déjà présent' }
  else { Backup-File (Join-Path $HOME '.codex\config.toml'); codex mcp add jarvis -- $node $relay }
} else { 'Codex introuvable' }
