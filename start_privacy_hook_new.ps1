while ($true) {
  $p = Get-CimInstance Win32_Process |
    Where-Object { $_.Name -eq "ToDesk.exe" -and $_.CommandLine -match "--isVideoSession=true" } |
    Select-Object -First 1

  if ($p) {
    frida -p $p.ProcessId -l "E:\Desktop\todesk\debug_privacy_new.js"
    break
  }

  Start-Sleep -Milliseconds 300
}
