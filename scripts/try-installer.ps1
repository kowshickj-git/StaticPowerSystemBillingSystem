# Installs the MSI, uses the installed program, installs it again over itself, and removes it.
# It is only for the clean, throwaway machine of the GitHub build and refuses to run anywhere else.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'This installs and removes software, so it only runs on the GitHub build machine.' }

$name = 'Static Power System Billing Software'
$root = Split-Path $PSScriptRoot -Parent
$msi = Get-Item (Join-Path $root 'release\*.msi')
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version

$script:passed = 0
function Assert-That([bool]$ok, [string]$what) {
  if (-not $ok) { throw "FAILED: $what" }
  $script:passed++
  Write-Host "ok   $what"
}
function Invoke-Msi([string]$action, [string]$target) {
  $log = Join-Path $env:RUNNER_TEMP "msi-$([guid]::NewGuid().ToString('N')).log"
  $p = Start-Process msiexec.exe -ArgumentList "$action `"$target`" /qn /norestart /l*v `"$log`"" -Wait -PassThru
  if ($p.ExitCode -ne 0) {
    Get-Content $log -Tail 60 | Write-Host
    throw "msiexec $action ended with code $($p.ExitCode)"
  }
}
function Find-Entry {
  Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue |
    ForEach-Object { Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue } | Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like "$name*" }
}
function Find-Shortcut {
  foreach ($folder in 'Programs', 'CommonPrograms', 'DesktopDirectory', 'CommonDesktopDirectory') {
    $path = [Environment]::GetFolderPath($folder)
    if ($path) { Get-ChildItem $path -Recurse -Filter "$name*.lnk" -ErrorAction SilentlyContinue }
  }
}

Assert-That (@(Find-Entry).Count -eq 0) 'the machine starts without the software'

# Books that already exist must survive installing and removing.
$data = Join-Path $env:APPDATA $name
New-Item -ItemType Directory -Force (Join-Path $data 'companies') | Out-Null
$marker = Join-Path $data 'companies\keep me.txt'
Set-Content $marker 'This stands for the books.'

Invoke-Msi '/i' $msi.FullName
$entry = @(Find-Entry)
Assert-That ($entry.Count -eq 1) 'it is listed once in Installed apps'
Assert-That ($entry[0].DisplayVersion -like "$version*") "the listed version is $version"

$links = @(Find-Shortcut)
Assert-That ($links.Count -eq 2) "there is a Start menu and a desktop shortcut ($($links.Count) found)"
$shell = New-Object -ComObject WScript.Shell
$targets = @($links | ForEach-Object { $shell.CreateShortcut($_.FullName).TargetPath } | Sort-Object -Unique)
Assert-That ($targets.Count -eq 1 -and (Test-Path $targets[0])) "both open $($targets[0])"
$exe = $targets[0]

$info = (Get-Item $exe).VersionInfo
Assert-That ($info.ProductName -eq $name -and $info.ProductVersion -like "$version*") "the program says $($info.ProductName) $($info.ProductVersion)"
$folder = Split-Path $exe
foreach ($file in 'LICENSES.libraries.txt', 'LICENSES.chromium.html', 'LICENSE.electron.txt', 'resources\app.asar') { Assert-That (Test-Path (Join-Path $folder $file)) "$file is included" }
$size = [math]::Round((Get-ChildItem $folder -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)

# Open it the way the shortcut does, and wait for its window.
$env:SPS_DATA_DIR = Join-Path $env:RUNNER_TEMP 'shortcut data'
$env:SPS_DOCS_DIR = Join-Path $env:RUNNER_TEMP 'shortcut docs'
$watch = [Diagnostics.Stopwatch]::StartNew()
$p = Start-Process $exe -PassThru
do { Start-Sleep -Milliseconds 100; $p.Refresh() } until ($p.HasExited -or $p.MainWindowHandle -ne 0 -or $watch.Elapsed.TotalSeconds -gt 60)
$opened = [math]::Round($watch.Elapsed.TotalSeconds, 1)
Assert-That (-not $p.HasExited -and $p.MainWindowTitle -eq $name) "its window opens ($opened s)"
[void]$p.CloseMainWindow()
Assert-That ($p.WaitForExit(20000)) 'it closes by itself when asked'
Assert-That (-not (Test-Path (Join-Path $env:SPS_DATA_DIR 'error.log'))) 'it wrote no errors'
Remove-Item Env:SPS_DATA_DIR, Env:SPS_DOCS_DIR

# It must not be usable as a general-purpose program runner.
$out = Join-Path $env:RUNNER_TEMP 'node-output.txt'
$env:ELECTRON_RUN_AS_NODE = '1'
$env:SPS_DATA_DIR = Join-Path $env:RUNNER_TEMP 'node data'
$p = Start-Process $exe -ArgumentList '-e', '"console.log(''RAN'')"' -RedirectStandardOutput $out -PassThru
[void]$p.WaitForExit(8000)
Remove-Item Env:ELECTRON_RUN_AS_NODE, Env:SPS_DATA_DIR
Assert-That ("$(Get-Content $out -Raw)" -notmatch 'RAN') 'it only runs its own code'
Get-Process | Where-Object { $_.Path -eq $exe } | Stop-Process -Force
Start-Sleep -Seconds 2

# The whole app test, on the installed program.
$env:APP_EXE = $exe
& node (Join-Path $root 'tests\app.e2e.mjs')
Assert-That ($LASTEXITCODE -eq 0) 'every app check passes on the installed program'
Remove-Item Env:APP_EXE

# Installing it again must replace it, not add a second one.
Invoke-Msi '/i' $msi.FullName
Assert-That (@(Find-Entry).Count -eq 1 -and @(Find-Shortcut).Count -eq 2 -and (Test-Path $exe)) 'installing it again leaves exactly one copy'

Invoke-Msi '/x' $msi.FullName
Assert-That (@(Find-Entry).Count -eq 0) 'it is gone from Installed apps'
Assert-That (@(Find-Shortcut).Count -eq 0) 'its shortcuts are gone'
Assert-That (-not (Test-Path $exe)) 'its program files are gone'
Assert-That ((Get-Content $marker) -eq 'This stands for the books.') 'the books are still there'
Remove-Item $data -Recurse -Force
Write-Host "`nThe installer works: $script:passed checks passed. Installed, used, installed again and removed, books kept. First window in $opened s, $size MB installed to $folder, installer $([math]::Round($msi.Length / 1MB)) MB."
