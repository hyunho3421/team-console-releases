param([int]$AppProcessId, [ValidateSet('Start','Read','DismissSetup','Open','Install','Build','Ops','OpsClose')][string]$Action, [string]$Executable)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if ($Action -eq 'Start') {
    (Start-Process -FilePath $Executable -PassThru).Id
    return
}
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$automation = [System.Windows.Automation.AutomationElement]
$matchPid = [System.Windows.Automation.PropertyCondition]::new($automation::ProcessIdProperty, $AppProcessId)
$window = $automation::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $matchPid)
if (!$window) {
    if ($Action -ne 'Read') { throw "App window not found for process $AppProcessId" }
    return
}
$elements = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
if ($Action -eq 'Read') {
    foreach ($element in $elements) { if ($element.Current.Name) { $element.Current.Name } }
    return
}
foreach ($button in $elements) {
    if ($button.Current.ControlType -ne [System.Windows.Automation.ControlType]::Button -or !$button.Current.IsEnabled) { continue }
    $name = $button.Current.Name
    if (($Action -eq 'Ops' -and $name -eq '운영 센터') -or ($Action -eq 'OpsClose' -and $name -eq '운영 센터 닫기') -or ($Action -eq 'Build' -and $name -eq '빌드') -or ($Action -eq 'DismissSetup' -and $name -eq '초기 설정 닫기') -or
        ($Action -eq 'Open' -and $name -eq '업데이트') -or
        ($Action -eq 'Install' -and $name -eq '업데이트하고 다시 시작')) {
        if ($Action -eq 'Build' -or $Action -eq 'Ops') {
            $pattern = $null
            if ($button.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$pattern)) {
                $pattern.Expand()
            } else {
                $button.SetFocus()
                Add-Type -AssemblyName System.Windows.Forms
                [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
            }
            return
        }
        $button.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        return
    }
}
throw "Enabled $Action button not found"
