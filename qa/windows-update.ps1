$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Requires a disposable hosted Windows desktop' }
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$dir = Join-Path $env:RUNNER_TEMP 'jp-app'
$setup = Join-Path $env:RUNNER_TEMP 'old.exe'
Invoke-WebRequest 'https://github.com/hyunho3421/team-console-releases/releases/download/v0.28.45/JPConsole_0.28.45_x64-setup.exe' -OutFile $setup
if ((Get-FileHash $setup).Hash -ne '01d107845e3e057b8e01ee93a2d777c8053a8b582f8bcf3d80ba2ba4b49c98e4') { throw 'Unexpected previous installer' }
Start-Process $setup -ArgumentList "/S /D=$dir" -Wait
$exe = Join-Path $dir 'jp-console.exe'
if ((Get-FileHash $exe).Hash -ne 'ed33976647f5280a93e7df5f4359723b7ab87a31c40fff6cbf108565f91232e2') { throw 'Unexpected previous executable' }
$profileDir = Join-Path $env:APPDATA 'com.teamconsole.app'
New-Item -ItemType Directory -Force $profileDir | Out-Null
$team = [Guid]::NewGuid().ToString()
@{ activeTeamId=$team; teams=@(@{id=$team;name='Windows acceptance';dir=$env:RUNNER_TEMP;members=@()}) } | ConvertTo-Json -Depth 6 | Set-Content (Join-Path $profileDir 'projects.json')
'{"mode":"windows","selected":"windows","distro":""}' | Set-Content (Join-Path $profileDir 'runtime.json')
$env:CT_RUNTIME='windows'
$app=Start-Process $exe -PassThru
$automation=[System.Windows.Automation.AutomationElement]
$matchPid=[System.Windows.Automation.PropertyCondition]::new($automation::ProcessIdProperty,$app.Id)
function Buttons {
    $window=$automation::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children,$matchPid)
    if ($window) { $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition) }
}
function Invoke-Button($b) { $b.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
$end=(Get-Date).AddMinutes(2)
$noticed=$false
$clicked=$false
while ((Get-Date) -lt $end -and !$clicked) {
    $els=@(Buttons)
    $text=($els | ForEach-Object { $_.Current.Name }) -join ' '
    if ($text -like '*0.28.47*업데이트가 있습니다*') { $noticed=$true }
    foreach ($b in $els) {
        if ($b.Current.ControlType -ne [System.Windows.Automation.ControlType]::Button -or !$b.Current.IsEnabled) { continue }
        $name=$b.Current.Name
        if ($name -eq '초기 설정 닫기') { Invoke-Button $b; break }
        if ($noticed -and $name -eq '업데이트하고 다시 시작') { Invoke-Button $b; $clicked=$true; break }
        if ($noticed -and $name -like '앱 업데이트 · 현재 0.28.45*' -and $text -notlike '*업데이트하고 다시 시작*') { Invoke-Button $b; break }
    }
    Start-Sleep -Milliseconds 500
}
if (!$clicked) { throw "Update notice or install action unavailable. Notice=$noticed; controls=$text" }
$end=(Get-Date).AddMinutes(3)
do {
    Start-Sleep 1
    $new=Get-Process jp-console -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe -and $_.Id -ne $app.Id }
} until ($new -or (Get-Date) -gt $end)
if (!$new -or (Get-FileHash $exe).Hash -ne '92645af53b9eb9190fc59a7cf8605bd1493bd581a5ee0bd75c29b4f0a76495cd') { throw 'Expected released executable did not relaunch' }
if ((Get-Content (Join-Path $profileDir 'projects.json') -Raw | ConvertFrom-Json).activeTeamId -ne $team) { throw 'Project was not preserved' }
if (!(Get-ChildItem (Join-Path $profileDir 'updates/backups') -Filter '0.28.45-*')) { throw 'Missing update backup' }
"Verified 0.28.45 -> 0.28.47: automatic notice, signed installation, new process, saved project and backup."
