# Sets up the software from the Setup ZIP the way a person does: unpack it, open Setup, use the software,
# set it up again, change to the local version, use that, and remove it. The books must survive all of it.
# It is only for the clean, throwaway machine of the GitHub build and refuses to run anywhere else.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true') { throw 'This installs and removes software, so it only runs on the GitHub build machine.' }

$name = 'Static Power System Billing Software'
$root = Split-Path $PSScriptRoot -Parent
$zip = Get-Item (Join-Path $root 'release\*-Setup.zip')
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$temp = $env:RUNNER_TEMP

$script:passed = 0
function Assert-That([bool]$ok, [string]$what) {
  if (-not $ok) { throw "FAILED: $what" }
  $script:passed++
  Write-Host "ok   $what"
}
$uninstall = 'Software\Microsoft\Windows\CurrentVersion\Uninstall'
function Find-Entry {
  Get-ChildItem "HKCU:\$uninstall", "HKLM:\$uninstall", "HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall" -ErrorAction SilentlyContinue |
    ForEach-Object { Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue } | Where-Object { $_.PSObject.Properties['DisplayName'] -and $_.DisplayName -like "$name*" }
}
$links = @((Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) "$name.lnk"), (Join-Path ([Environment]::GetFolderPath('Programs')) "$name.lnk"))
$shell = New-Object -ComObject WScript.Shell
function Get-LinkTarget([string]$file) { $shell.CreateShortcut($file).TargetPath }
function Get-LinkCount { @($links | Where-Object { Test-Path -LiteralPath $_ }).Count }

# Unpacked as people do it, in a folder with a difficult name, and marked by Windows as coming from the internet.
$folder = Join-Path $temp 'From WhatsApp (1) & more'
New-Item -ItemType Directory -Force $folder | Out-Null
& "$env:SystemRoot\System32\tar.exe" -xf $zip.FullName -C $folder
if ($LASTEXITCODE -ne 0) { throw 'Windows could not unpack the ZIP.' }
$top = @(Get-ChildItem -LiteralPath $folder)
Assert-That ($top.Count -eq 1 -and $top[0].Name -eq "$name $version") 'the ZIP has one folder with the name and version'
$base = $top[0].FullName
Assert-That ((@(Get-ChildItem -LiteralPath $base -Name | Sort-Object) -join ', ') -eq 'project, Read me first.txt, setup, Setup.cmd, User guide.html') 'a person sees Setup, Read me first, User guide and two folders'
$files = @(Get-ChildItem -LiteralPath $base -Recurse -File)
foreach ($f in $files) { Set-Content -LiteralPath $f.FullName -Stream Zone.Identifier -Value "[ZoneTransfer]`r`nZoneId=3" }
$size = [math]::Round($zip.Length / 1MB)

function Start-Setup([string[]]$options, [string]$file = 'Setup.cmd') {
  $p = Start-Process "$env:SystemRoot\System32\cmd.exe" -ArgumentList "/d /s /c `"`"$base\$file`" $($options -join ' ')`"" -PassThru -WindowStyle Hidden
  $null = $p.Handle # without this, the exit code can be lost
  if (-not $p.WaitForExit(300000)) { $p.Kill(); throw "Setup $options did not finish" }
  if ($p.ExitCode -notin 0, 3, 4) { Get-Content (Join-Path ([IO.Path]::GetTempPath()) 'Static Power System Setup\setup.log') -Tail 30 -ErrorAction SilentlyContinue | Write-Host }
  $p.ExitCode
}

# Opens the software from its desktop icon, and waits for its window.
function Start-FromDesktop([string]$label) {
  $env:SPS_DATA_DIR = Join-Path $temp "$label data"
  $env:SPS_DOCS_DIR = Join-Path $temp "$label docs"
  $watch = [Diagnostics.Stopwatch]::StartNew()
  Start-Process -FilePath $links[0]
  do {
    Start-Sleep -Milliseconds 200
    $p = Get-Process | Where-Object { $_.MainWindowTitle -eq $name } | Select-Object -First 1
  } until ($p -or $watch.Elapsed.TotalSeconds -gt 90)
  Assert-That ($null -ne $p) "$label`: its desktop icon opens it ($([math]::Round($watch.Elapsed.TotalSeconds, 1)) s)"
  $p
}
function Stop-Software($p, [string]$label) {
  Start-Sleep -Seconds 2
  [void]$p.CloseMainWindow()
  Assert-That ($p.WaitForExit(30000)) "$label`: it closes by itself when asked"
  Assert-That (-not (Test-Path (Join-Path $env:SPS_DATA_DIR 'error.log'))) "$label`: it wrote no errors"
  Remove-Item Env:SPS_DATA_DIR, Env:SPS_DOCS_DIR
}

Assert-That (@(Find-Entry).Count -eq 0 -and (Get-LinkCount) -eq 0) 'the machine starts without the software'

# Books that already exist must survive everything.
$data = Join-Path $env:APPDATA $name
New-Item -ItemType Directory -Force (Join-Path $data 'companies') | Out-Null
$marker = Join-Path $data 'companies\keep me.txt'
Set-Content $marker 'This stands for the books.'

# The window, as a double-click opens it. Closing it changes nothing.
Start-Process "$env:SystemRoot\System32\cmd.exe" -ArgumentList "/d /s /c `"`"$base\Setup.cmd`"`"" -WindowStyle Hidden
$watch = [Diagnostics.Stopwatch]::StartNew()
do {
  Start-Sleep -Milliseconds 200
  $p = Get-Process | Where-Object { $_.MainWindowTitle -eq "Set up $name" } | Select-Object -First 1
} until ($p -or $watch.Elapsed.TotalSeconds -gt 90)
Assert-That ($null -ne $p) "a double-click on Setup opens its window ($([math]::Round($watch.Elapsed.TotalSeconds, 1)) s)"
[void]$p.CloseMainWindow()
Assert-That ($p.WaitForExit(20000) -and @(Find-Entry).Count -eq 0 -and (Get-LinkCount) -eq 0) 'closing it changes nothing'

# 1. The normal version.
Assert-That ((Start-Setup '--silent') -eq 0) 'Setup puts in the normal version'
$entry = @(Find-Entry)
Assert-That ($entry.Count -eq 1 -and $entry[0].DisplayVersion -like "$version*") "it is listed once in Installed apps, as version $version"
Assert-That ((Get-LinkCount) -eq 2) 'its icon is on the desktop and in the Start menu'
$exe = Get-LinkTarget $links[0]
Assert-That ((Test-Path $exe) -and (Get-LinkTarget $links[1]) -eq $exe) "both open $exe"
Stop-Software (Start-FromDesktop 'normal version') 'normal version'
Assert-That ((Start-Setup '--silent') -eq 0 -and @(Find-Entry).Count -eq 1 -and (Get-LinkCount) -eq 2 -and (Test-Path $exe)) 'setting it up again leaves exactly one copy'

# 2. Setup does not touch a program that is open, and does not use damaged files.
$p = Start-FromDesktop 'open copy'
New-Item -ItemType Directory -Force $data | Out-Null
$lock = [IO.File]::Open((Join-Path $data 'lockfile'), 'OpenOrCreate', 'ReadWrite', 'None')
Assert-That ((Start-Setup '--silent') -eq 3) 'it does not update the software while it is open'
$lock.Close()
Remove-Item (Join-Path $data 'lockfile')
Stop-Software $p 'open copy'
$victim = Join-Path $base 'project\dist\icon.png'
$good = [IO.File]::ReadAllBytes($victim)
[IO.File]::WriteAllBytes($victim, [byte[]]::new(100))
Assert-That ((Start-Setup '--silent') -eq 4) 'it does not use a damaged ZIP'
[IO.File]::WriteAllBytes($victim, $good)

# 3. The local version takes its place, also from the Setup file inside "project".
Assert-That ((Start-Setup @('--silent', '--local') 'project\Setup.cmd') -eq 0) 'Setup changes it to the local version'
$local = Join-Path $env:LOCALAPPDATA "Programs\$name local version"
$entry = @(Find-Entry)
Assert-That ($entry.Count -eq 1 -and $entry[0].PSChildName -eq 'com.staticpowersystems.billing.local' -and $entry[0].DisplayVersion -eq $version) 'it is listed once, as the local version'
Assert-That (-not (Test-Path $exe)) 'the normal version is gone'
$runtime = Join-Path $local 'node_modules\electron\dist\electron.exe'
Assert-That ((Get-LinkCount) -eq 2 -and (Get-LinkTarget $links[0]) -eq $runtime -and (Get-LinkTarget $links[1]) -eq $runtime) 'the same two icons open the local version'
$official = Join-Path $root 'node_modules\electron\dist\electron.exe'
Assert-That ((Get-FileHash $runtime).Hash -eq (Get-FileHash $official).Hash) 'it uses the official Electron program, unchanged'
$marked = @(Get-ChildItem -LiteralPath $local -Recurse -File | Where-Object { Get-Item -LiteralPath $_.FullName -Stream Zone.Identifier -ErrorAction SilentlyContinue })
Assert-That ($marked.Count -eq 0) 'none of its files is marked as coming from the internet'
Stop-Software (Start-FromDesktop 'local version') 'local version'

# The whole app test, on the local version as it was set up.
$env:APP_ELECTRON = $runtime
$env:APP_DIR = $local
& node (Join-Path $root 'tests\app.e2e.mjs')
Assert-That ($LASTEXITCODE -eq 0) 'every app check passes on the local version'
Remove-Item Env:APP_ELECTRON, Env:APP_DIR
Set-Content (Join-Path $local 'my own file.txt') 'mine'
Assert-That ((Start-Setup '--silent') -eq 0 -and (Test-Path $runtime) -and (Get-Content (Join-Path $local 'my own file.txt')) -eq 'mine') 'setting it up again keeps the kind, and a file of the person'
Remove-Item (Join-Path $local 'my own file.txt')

# 4. Removed the way Settings > Apps does it.
$quiet = @(Find-Entry)[0].QuietUninstallString
Assert-That ($quiet -match '^"([^"]+)" (.+)$' -and $matches[1] -eq $runtime) 'Windows knows how to remove it'
$p = Start-Process $matches[1] -ArgumentList $matches[2] -PassThru
$null = $p.Handle
Assert-That ($p.WaitForExit(60000) -and $p.ExitCode -eq 0) 'it removes itself'
$watch = [Diagnostics.Stopwatch]::StartNew()
while ((Test-Path $local) -and $watch.Elapsed.TotalSeconds -lt 60) { Start-Sleep -Milliseconds 300 }
Assert-That (-not (Test-Path $local)) 'its program files are gone'
Assert-That (@(Find-Entry).Count -eq 0) 'it is gone from Installed apps'
Assert-That ((Get-LinkCount) -eq 0) 'its icons are gone'

# 5. It can also be opened straight from the unpacked folder.
$env:SPS_DATA_DIR = Join-Path $temp 'folder data'
$env:SPS_DOCS_DIR = Join-Path $temp 'folder docs'
Start-Process "$env:SystemRoot\System32\cmd.exe" -ArgumentList "/d /s /c `"`"$base\project\Start Billing Software.cmd`"`"" -WindowStyle Hidden
$watch = [Diagnostics.Stopwatch]::StartNew()
do {
  Start-Sleep -Milliseconds 200
  $p = Get-Process | Where-Object { $_.MainWindowTitle -eq $name } | Select-Object -First 1
} until ($p -or $watch.Elapsed.TotalSeconds -gt 90)
Assert-That ($null -ne $p) '"Start Billing Software" in the project folder opens it without Node.js or the internet'
Stop-Software $p 'project folder'

# 6. A person without administrator rights, with their own desktop.
$user = 'sps-tester'
$secret = ConvertTo-SecureString ("Aa1!" + [guid]::NewGuid().ToString('N').Substring(0, 12)) -AsPlainText -Force
New-LocalUser -Name $user -Password $secret -PasswordNeverExpires | Out-Null
Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $user
$public = Join-Path $env:PUBLIC 'sps setup'
Copy-Item -LiteralPath $base -Destination $public -Recurse
$runner = Join-Path $env:PUBLIC 'sps-run.ps1'
$answer = Join-Path $env:PUBLIC 'sps-answer.json'
Set-Content $runner @'
param([string]$setup, [string]$answer, [string]$options)
$me = [Security.Principal.WindowsIdentity]::GetCurrent()
# Started from the build's own account, this has that person's folders. They are changed to this person's.
$env:USERPROFILE = (Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$($me.User.Value)").ProfileImagePath
$env:USERNAME = Split-Path $env:USERPROFILE -Leaf
$env:HOMEDRIVE = Split-Path $env:USERPROFILE -Qualifier
$env:HOMEPATH = Split-Path $env:USERPROFILE -NoQualifier
$env:LOCALAPPDATA = "$env:USERPROFILE\AppData\Local"
$env:APPDATA = "$env:USERPROFILE\AppData\Roaming"
$env:TEMP = "$env:LOCALAPPDATA\Temp"; $env:TMP = $env:TEMP
New-Item -ItemType Directory -Force $env:TEMP, "$env:USERPROFILE\Desktop" | Out-Null
$watch = [Diagnostics.Stopwatch]::StartNew()
$p = Start-Process "$env:SystemRoot\System32\cmd.exe" -ArgumentList "/d /s /c `"`"$setup`" $options`"" -PassThru -WindowStyle Hidden
$null = $p.Handle
$code = if ($p.WaitForExit(200000)) { $p.ExitCode } else { "still running: $((Get-Process | Where-Object { $_.ProcessName -match 'electron|msiexec|^Static' } | ForEach-Object { "$($_.ProcessName) $($_.Id)" }) -join ', ')" }
$name = 'Static Power System Billing Software'
$desktop = "$env:USERPROFILE\Desktop\$name.lnk"
$target = if (Test-Path $desktop) { (New-Object -ComObject WScript.Shell).CreateShortcut($desktop).TargetPath } else { '' }
@{ code = "$code"; admin = ([Security.Principal.WindowsPrincipal]$me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator); user = $env:USERPROFILE
   seconds = [math]::Round($watch.Elapsed.TotalSeconds, 1); desktop = (Test-Path $desktop); target = $target; works = [bool]($target -and (Test-Path $target))
   log = @(Get-Content "$env:TEMP\Static Power System Setup\setup.log" -Tail 6 -ErrorAction SilentlyContinue | ForEach-Object { "$_" }) -join ' // '
   installer = @(Get-Content "$env:TEMP\Static Power System Setup\installer.log" -Tail 4 -ErrorAction SilentlyContinue | ForEach-Object { "$_" }) -join ' // ' } | ConvertTo-Json | Set-Content $answer
if (-not $p.HasExited) { & taskkill.exe /f /t /pid $p.Id | Out-Null }
'@
Set-Content $answer ''
& icacls $answer /grant "*S-1-5-32-545:(M)" | Out-Null
# Signed in the way a person at the screen is. The Windows Installer does not serve background tasks.
$credential = [pscredential]::new("$env:COMPUTERNAME\$user", $secret)
function Start-AsUser([string]$options) {
  Set-Content $answer ''
  $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$runner`" -setup `"$public\Setup.cmd`" -answer `"$answer`" -options `"$options`""
  $p = Start-Process "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -ArgumentList $arguments -Credential $credential -LoadUserProfile -WorkingDirectory $env:PUBLIC -PassThru -WindowStyle Hidden
  if (-not $p.WaitForExit(300000)) { throw 'Setup as another person did not finish.' }
  $text = "$(Get-Content $answer -Raw)".Trim()
  if (-not $text) { throw 'Setup as another person gave no answer.' }
  Write-Host $text
  $text | ConvertFrom-Json
}

# Windows Server does not let ordinary people install programs. Setup has to notice that and change nothing.
$r = Start-AsUser '--silent'
Assert-That (-not $r.admin) 'this person is not an administrator'
Assert-That ($r.code -eq '2' -and -not $r.desktop) 'where Windows does not let a person install programs, Setup says so and changes nothing'
# Windows 10 and 11 do let them. This machine is set the same way for the rest.
$policy = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Installer'
New-Item $policy -Force | Out-Null
Set-ItemProperty $policy -Name DisableMSI -Value 0 -Type DWord
$r = Start-AsUser '--silent'
Assert-That ($r.code -eq '0' -and $r.desktop -and $r.works -and $r.target -like "$($r.user)\*") "without administrator rights: the normal version is set up in their own folder ($($r.seconds) s)"
$r = Start-AsUser '--silent --local'
Assert-That ($r.code -eq '0' -and $r.desktop -and $r.works -and $r.target -like "$($r.user)\*local version*") "without administrator rights: the local version is set up in their own folder ($($r.seconds) s)"
Remove-LocalUser $user

Assert-That ((Get-Content $marker) -eq 'This stands for the books.') 'the books are still there'
Remove-Item $data -Recurse -Force
Write-Host "`nThe Setup ZIP works: $script:passed checks passed. Both versions were set up, used, set up again and removed, also without administrator rights, and the books were kept. ZIP $size MB, $($files.Count) files."
