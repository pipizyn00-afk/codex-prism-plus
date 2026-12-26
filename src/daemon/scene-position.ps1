param([Parameter(Mandatory)][ValidatePattern('^CodexPrism[a-f0-9]{32}$')][string]$Title,
      [Parameter(Mandatory)][string]$Engine,[Parameter(Mandatory)][string]$Project)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class ScenePlacement {
  [StructLayout(LayoutKind.Sequential)] public struct Rect {public int L,T,R,B;}
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(IntPtr cls,string title);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out Rect r);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int w,int height,uint flags);
}
'@
[void][ScenePlacement]::SetProcessDPIAware()
$x=[ScenePlacement]::GetSystemMetrics(76)+[ScenePlacement]::GetSystemMetrics(78)-1
$y=[ScenePlacement]::GetSystemMetrics(77)+[ScenePlacement]::GetSystemMetrics(79)-1
if($x -lt 100 -or $y -lt 100){throw 'Invalid virtual screen'}
$arg='-control openWallpaper -file "'+$Project+'" -playInWindow '+$Title+' -width 2560 -height 1440 -borderless true -x '+$x+' -y '+$y
Start-Process -FilePath $Engine -WorkingDirectory (Split-Path -LiteralPath $Engine) -WindowStyle Hidden -ArgumentList $arg
$clock=[Diagnostics.Stopwatch]::StartNew()
$good=0
while($clock.ElapsedMilliseconds -lt 6500){
  $h=[IntPtr]::Zero
  foreach($candidate in (Get-Process -Name wallpaper32)){
    if($candidate.MainWindowTitle -ceq $Title){$h=$candidate.MainWindowHandle;break}
  }
  if($h -eq [IntPtr]::Zero){$h=[ScenePlacement]::FindWindow([IntPtr]::Zero,$Title)}
  if($h -ne [IntPtr]::Zero){
    [uint32]$ownerId=0
    [void][ScenePlacement]::GetWindowThreadProcessId($h,[ref]$ownerId)
    if((Get-Process -Id $ownerId).Path -ne $Engine){throw 'Unexpected owner'}
    $r=New-Object ScenePlacement+Rect
    if(![ScenePlacement]::GetWindowRect($h,[ref]$r)){throw 'Missing capture window'}
    if($good -eq 0 -or $r.L -ne $x -or $r.T -ne $y){
      if(![ScenePlacement]::SetWindowPos($h,[IntPtr]1,$x,$y,0,0,17)){throw 'Placement failed'}
      $good=1
    }else{$good++}
    if($good -ge 24){Write-Output 'edge-ready';exit 0}
  }
  Start-Sleep -Milliseconds 40
}
$seen=if($null -ne $r){"$($r.L),$($r.T)"}else{'none'}
throw "Scene position $seen expected $x,$y count $good"
