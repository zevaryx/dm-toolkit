#Requires -Version 7
# Tests the Windows installer and launch.cmd. Installs for the current user, so it
# refuses to run where DM Toolkit is installed already. For a throwaway computer.
param(
    [Parameter(Mandatory)][string]$Dir,
    # The same with a higher version, for example 99.0.0.
    [Parameter(Mandatory)][string]$NextDir
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
# Some of the programs here are meant to fail.
$PSNativeCommandUseErrorActionPreference = $false

$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$setup = Join-Path (Resolve-Path $Dir) 'dm-toolkit-setup.exe'
$nextSetup = Join-Path (Resolve-Path $NextDir) 'dm-toolkit-setup.exe'
$place = Join-Path $env:LOCALAPPDATA 'Programs\DM Toolkit'
$app = Join-Path $place 'app'
$launch = Join-Path $app 'launch.cmd'
$uninstaller = Join-Path $place 'uninstall.exe'
$usual = Join-Path $env:LOCALAPPDATA 'DM Toolkit'
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'DM Toolkit'
$desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) 'DM Toolkit.lnk'
$entry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\DM Toolkit'
$port = 38120
$site = "http://localhost:$port"
$password = 'a long test password'
$script:failures = 0

if ((Test-Path $place) -or (Test-Path $usual) -or (Test-Path $entry)) {
    Write-Host "DM Toolkit is or was installed here. This test would change it, so it stops."
    exit 2
}

function Check([string]$Name, [scriptblock]$Test) {
    $ok = $false
    try { $ok = [bool](& $Test) } catch { Write-Host "     $_" }
    if ($ok) { Write-Host "ok   $Name" } else { Write-Host "FAIL $Name"; $script:failures++ }
}

# Runs a program to its end and returns its exit code. $Arguments is one string,
# since NSIS reads some of its options without quotes.
function Invoke-Setup([string]$Path, [string]$Arguments) {
    $process = Start-Process -FilePath $Path -ArgumentList $Arguments -PassThru
    $null = $process.Handle # without this, ExitCode stays empty
    if (-not $process.WaitForExit(300000)) {
        $process.Kill($true)
        throw "$Path did not end within 5 minutes."
    }
    $process.ExitCode
}

function Wait-Until([int]$Seconds, [scriptblock]$Test) {
    $end = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $end) {
        try { if (& $Test) { return $true } } catch { $null = $_ }
        Start-Sleep -Milliseconds 300
    }
    $false
}

function Get-AppProcess {
    $node = Join-Path $app 'node\node.exe'
    Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $node }
}

function Get-Session($Browser) {
    (Invoke-WebRequest "$site/api/session" -WebSession $Browser -TimeoutSec 5).Content | ConvertFrom-Json
}

function New-Browser { [Microsoft.PowerShell.Commands.WebRequestSession]::new() }

# Returns the status code.
function Send-Json([string]$Path, $Body, $Browser) {
    $answer = Invoke-WebRequest "$site$Path" -Method Post -WebSession $Browser -Headers @{ Origin = $site } `
        -ContentType 'application/json' -Body ($Body | ConvertTo-Json -Compress) -SkipHttpErrorCheck
    [int]$answer.StatusCode
}

function Start-App {
    # Standard input is empty, so that the wait for a key ends at once.
    $null = Start-Process -FilePath $launch -ArgumentList "--port $port" -PassThru -WindowStyle Hidden `
        -RedirectStandardInput "$work\empty" -RedirectStandardOutput "$work\app.log" -RedirectStandardError "$work\app.err"
    if (-not (Wait-Until 90 { Get-Session (New-Browser) })) {
        Get-Content "$work\app.log", "$work\app.err" | ForEach-Object { Write-Host "     | $_" }
        throw 'The app did not start.'
    }
}

# There is no Ctrl+C from here, so this is like closing the window.
function Stop-App {
    Get-AppProcess | Stop-Process -Force
    if (-not (Wait-Until 20 { -not (Get-AppProcess) })) { throw 'The app did not stop.' }
    # Its cmd.exe ends a moment later.
    Start-Sleep -Seconds 1
}

function Get-InstalledVersion { (Get-Content (Join-Path $app 'package.json') -Raw | ConvertFrom-Json).version }
function Get-Link([string]$Path) { (New-Object -ComObject WScript.Shell).CreateShortcut($Path) }

$work = Join-Path ([IO.Path]::GetTempPath()) "dm toolkit test $PID"
$null = New-Item -ItemType Directory $work
$null = New-Item -ItemType File "$work\empty"
# A space, an ampersand, an exclamation mark, a letter outside ASCII, and a
# backslash at the end: all of these can go wrong in launch.cmd.
$data = Join-Path $work "my d$([char]0xE5)ta & more!"
$oldPath = $env:PATH
$oldData = $env:DMTK_DATA

try {
    $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
    $env:DMTK_DATA = "$data\"
    Check 'no Node in the PATH' { -not (Get-Command node -ErrorAction SilentlyContinue) }
    Check 'no Git in the PATH' { -not (Get-Command git -ErrorAction SilentlyContinue) }

    # First install. /D= must not change the folder.
    $code = Invoke-Setup $setup "/S /D=$work\elsewhere"
    Check 'install exits 0' { $code -eq 0 }
    if (-not (Test-Path $launch)) { throw 'The rest needs a working install.' }
    $first = Get-InstalledVersion
    Check 'install: always the same folder' { -not (Test-Path "$work\elsewhere") }
    Check 'install: no other copies' { -not (Test-Path "$app.new") -and -not (Test-Path "$app.old") }
    Check 'the launcher runs' { (& $launch --version) -eq $first }
    Check 'the launcher passes on a failure' { $null = '' | & $launch --port 0 2>&1; $LASTEXITCODE -eq 1 }
    Check 'uninstall entry has the version' { (Get-ItemProperty $entry).DisplayVersion -eq $first }
    foreach ($link in "$menu\DM Toolkit.lnk", $desktop) {
        Check "shortcut opens the app: $link" {
            $found = Get-Link $link
            $found.TargetPath -eq $launch -and $found.Arguments -eq '--open'
        }
    }
    Check 'shortcut resets the password' {
        $found = Get-Link "$menu\Reset DM password.lnk"
        $found.TargetPath -eq $launch -and $found.Arguments -eq '--reset-password'
    }

    # The app itself.
    $me = New-Browser
    Start-App
    $file = Join-Path $data 'running.json'
    Check 'app: data goes to DMTK_DATA' { Wait-Until 10 { Test-Path -LiteralPath $file } }
    $key = (Get-Content -LiteralPath $file -Raw | ConvertFrom-Json).key
    Check 'sign in with the local key' { (Send-Json '/api/join' @{ key = $key; remember = $true } $me) -eq 200 }
    Check 'signed in' { (Get-Session $me).signedIn }
    $bell = Join-Path $root 'assets\sounds\bell.mp3'
    $answer = Invoke-WebRequest "$site/api/sounds?name=Test%20sound&group=effect" -Method Post -WebSession $me `
        -Headers @{ Origin = $site } -ContentType 'application/octet-stream' -InFile $bell -SkipHttpErrorCheck
    Check 'upload a sound' { $answer.StatusCode -eq 200 }
    Check 'set a password' { (Send-Json '/api/password' @{ current = $null; next = $password } $me) -eq 200 }
    Check 'still signed in' { (Get-Session $me).signedIn }

    # While it runs.
    $code = Invoke-Setup $nextSetup '/S'
    Check 'app runs: install exits 3' { $code -eq 3 }
    Check 'app runs: nothing changed' { (Get-InstalledVersion) -eq $first -and -not (Test-Path "$app.new") }
    $code = Invoke-Setup $uninstaller "/S _?=$place"
    Check 'app runs: uninstall exits 3' { $code -eq 3 }
    Check 'app runs: still answers' { (Get-Session $me).signedIn }
    Check 'second start with --open exits 0' {
        $text = & $launch --port $port --open 2>&1 | Out-String
        $LASTEXITCODE -eq 0 -and $text.Contains('already running')
    }
    Stop-App

    # Node refuses to start with this, so the check of the new version fails.
    $env:NODE_OPTIONS = '--no-such-option'
    $code = Invoke-Setup $nextSetup '/S'
    Remove-Item Env:NODE_OPTIONS
    Check 'failing check exits 1' { $code -eq 1 }
    Check 'failing check: old version runs' { (& $launch --version) -eq $first }
    Check 'failing check: nothing left over' { -not (Test-Path "$app.new") -and -not (Test-Path "$app.old") }

    # An open file, as a virus scanner may have it, keeps Windows from renaming app.
    $held = [IO.File]::Open("$app\package.json", 'Open', 'Read', 'Read')
    try { $code = Invoke-Setup $nextSetup '/S' } finally { $held.Dispose() }
    Check 'file in use exits 1' { $code -eq 1 }
    Check 'file in use: old version runs' { (& $launch --version) -eq $first }
    Check 'file in use: nothing left over' { -not (Test-Path "$app.new") -and -not (Test-Path "$app.old") }

    # A link in place of a folder of ours must not lead to files elsewhere.
    $precious = Join-Path $work 'precious'
    $null = New-Item -ItemType Directory $precious
    $null = New-Item -ItemType File "$precious\keep.txt"
    $null = New-Item -ItemType Junction -Path "$app.old" -Target $precious
    $code = Invoke-Setup $nextSetup '/S'
    Check 'a link is refused' { $code -eq 1 }
    Check 'a link: the files behind it are kept' { Test-Path "$precious\keep.txt" }
    [IO.Directory]::Delete("$app.old") # the link only

    # Update, after one that was cut short between its two renames. The desktop
    # shortcut was removed by the user.
    Rename-Item $app 'app.old'
    $null = New-Item -ItemType Directory "$app.new"
    $null = New-Item -ItemType File "$app.new\rest.txt"
    Remove-Item $desktop
    $code = Invoke-Setup $nextSetup '/S'
    Check 'update exits 0' { $code -eq 0 }
    $next = Get-InstalledVersion
    Check 'update: new version' { $next -ne $first -and (& $launch --version) -eq $next }
    Check 'update: uninstall entry' { (Get-ItemProperty $entry).DisplayVersion -eq $next }
    Check 'update: nothing left over' { -not (Test-Path "$app.new") -and -not (Test-Path "$app.old") -and -not (Test-Path "$app\rest.txt") }
    Check 'update: desktop shortcut stays away' { -not (Test-Path $desktop) }

    Start-App
    Check 'after the update: signed in as before' { (Get-Session $me).signedIn }
    Check 'after the update: new version' { (Get-Session $me).version -eq $next }
    Check 'after the update: sound is there' {
        $library = (Invoke-WebRequest "$site/api/sounds" -WebSession $me).Content | ConvertFrom-Json
        @($library.sounds | Where-Object name -EQ 'Test sound').Count -eq 1
    }
    Check 'after the update: password works' {
        (Send-Json '/api/join' @{ password = $password; remember = $false } (New-Browser)) -eq 200
    }
    Stop-App

    Check 'password reset exits 0' { $null = '' | & $launch --reset-password 2>&1; $LASTEXITCODE -eq 0 }
    Check 'password reset: is gone' { -not (Test-Path -LiteralPath (Join-Path $data 'password.json')) }

    # The usual place, when nothing says otherwise.
    Remove-Item Env:DMTK_DATA
    Start-App
    Check 'usual data folder: is used' { Test-Path "$usual\data" }
    Stop-App

    # Uninstall. The folder after _?= is where the uninstaller believes it is. It
    # must not listen to that. (Without _?= it would go on in the background.)
    $decoy = Join-Path $work 'decoy'
    $null = New-Item -ItemType Directory "$decoy\app"
    $null = New-Item -ItemType File "$decoy\app\launch.cmd"
    $null = New-Item -ItemType File "$app\not-ours.txt"
    $code = Invoke-Setup $uninstaller "/S _?=$decoy"
    Check 'uninstall exits 0' { $code -eq 0 }
    Check 'uninstall: program is gone' { -not (Test-Path $launch) -and -not (Test-Path "$app\node") }
    Check 'uninstall: only what it installed' { (Test-Path "$app\not-ours.txt") -and (Test-Path "$decoy\app\launch.cmd") }
    Check 'uninstall: shortcuts and entry are gone' { -not (Test-Path $menu) -and -not (Test-Path $entry) }
    Check 'uninstall: data is kept' { (Test-Path "$usual\data") -and (Test-Path -LiteralPath $data) }
} catch {
    Write-Host "FAIL $_"
    Write-Host $_.ScriptStackTrace
    $script:failures++
} finally {
    $env:PATH = $oldPath
    $env:DMTK_DATA = $oldData
    Get-AppProcess | Stop-Process -Force
    Start-Sleep -Seconds 1
    # All of these were made by this test: see the refusal at the top.
    foreach ($made in $place, $usual, $menu, $desktop, $entry, $work) {
        Remove-Item -LiteralPath $made -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Write-Host "`n$script:failures failure(s)"
exit [int]($script:failures -gt 0)
