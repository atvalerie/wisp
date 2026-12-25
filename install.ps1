# Installs wisp for you, with no admin rights and nothing outside one folder (kb/install-scripts.md).
#
#   irm https://raw.githubusercontent.com/atvalerie/wisp/main/install.ps1 | iex
#
# What it does, in order:
#   1. Checks this is 64-bit Windows, the one Windows build there is.
#   2. Downloads the latest release's wisp.exe from GitHub into the install folder.
#   3. Runs it once with `version`, so a broken download never replaces anything.
#   4. Moves it to %LOCALAPPDATA%\Programs\wisp\wisp.exe, or $env:WISP_INSTALL_DIR.
#   5. Adds that folder to your own PATH (not the system's), if it isn't there yet.
$ErrorActionPreference = "Stop"

$repo = if ($env:WISP_REPO) { $env:WISP_REPO } else { "atvalerie/wisp" }
$dir = if ($env:WISP_INSTALL_DIR) { $env:WISP_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\wisp" }
$url = "https://github.com/$repo/releases/latest/download/wisp.exe"
$exe = Join-Path $dir "wisp.exe"
$download = Join-Path $dir "wisp-download.exe"

# 1. Only 64-bit Windows has a release.
if (-not [Environment]::Is64BitOperatingSystem) {
  throw "wisp: no release is built for 32-bit Windows"
}

# 2. Download to a temporary name in the install folder.
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Write-Host "downloading $url"
# Windows PowerShell 5 draws its progress bar so slowly that a large download crawls.
$ProgressPreference = "SilentlyContinue"
Invoke-WebRequest -Uri $url -OutFile $download -UseBasicParsing

# 3. Run it once. It only prints its version.
$version = & $download version
if ($LASTEXITCODE -ne 0) {
  Remove-Item -Force $download
  throw "wisp: the downloaded program did not run, so nothing was installed"
}

# 4. Put it in place. A running wisp.exe can't be replaced but can be renamed,
#    and wisp removes the renamed one the next time it starts.
if (Test-Path $exe) {
  $stamp = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
  Move-Item -Force $exe "$exe.old-$stamp"
}
Move-Item -Force $download $exe
Write-Host "installed $version at $exe"

# 5. Add the folder to your own PATH, once.
$path = [Environment]::GetEnvironmentVariable("Path", "User")
if (($path -split ";") -contains $dir) {
  Write-Host "run wisp to start"
} else {
  $joined = (@($path, $dir) | Where-Object { $_ }) -join ";"
  [Environment]::SetEnvironmentVariable("Path", $joined, "User")
  $env:Path = "$env:Path;$dir"
  Write-Host "added $dir to your PATH. Open a new terminal, then run wisp"
}
