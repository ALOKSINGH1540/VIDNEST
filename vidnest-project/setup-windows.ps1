$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "Node.js is not installed or is not available in PATH. Install Node.js 18 or newer, then reopen this terminal."
}

Write-Host "Installing VidNest Node.js dependencies..." -ForegroundColor Cyan
npm.cmd install

Write-Host ""
Write-Host "Checking optional tools..." -ForegroundColor Cyan
foreach ($tool in @("ffmpeg", "yt-dlp", "whisper", "ollama")) {
  if (Get-Command $tool -ErrorAction SilentlyContinue) { Write-Host "$tool found" -ForegroundColor Green }
  else { Write-Host "$tool not found in PATH (see README.md for installation)" -ForegroundColor Yellow }
}
Write-Host ""
Write-Host "Setup complete. Start the app with: npm start" -ForegroundColor Green
