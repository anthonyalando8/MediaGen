param(
  [Parameter(Mandatory = $true)][ValidateSet('short', 'long')][string]$Fixture,
  [Parameter(Mandatory = $true)][string]$ChromePath,
  [int]$Port = 9222,
  [int]$EditorPort = 5173,
  [switch]$SkipExport
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$fixtureDir = Join-Path $repo "artifacts/motion-phase1/$Fixture"
$outputDir = Join-Path $repo "artifacts/motion-phase1c/$Fixture"
$downloadDir = $outputDir
$profileDir = Join-Path $env:TEMP "seabytes-phase1c-chrome-$Fixture"
New-Item -ItemType Directory -Force -Path $outputDir, $profileDir | Out-Null

function Receive-CdpMessage([System.Net.WebSockets.ClientWebSocket]$Socket) {
  $buffer = New-Object byte[] 65536
  $stream = [System.IO.MemoryStream]::new()
  do {
    $segment = [ArraySegment[byte]]::new($buffer)
    $result = $Socket.ReceiveAsync($segment, [Threading.CancellationToken]::None).GetAwaiter().GetResult()
    if ($result.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) {
      throw 'Chrome DevTools websocket closed unexpectedly'
    }
    $stream.Write($buffer, 0, $result.Count)
  } until ($result.EndOfMessage)
  return [Text.Encoding]::UTF8.GetString($stream.ToArray()) | ConvertFrom-Json
}

$script:nextId = 0
function Invoke-Cdp(
  [System.Net.WebSockets.ClientWebSocket]$Socket,
  [string]$Method,
  [hashtable]$Params = @{}
) {
  $script:nextId += 1
  $id = $script:nextId
  $payload = @{ id = $id; method = $Method; params = $Params } | ConvertTo-Json -Compress -Depth 100
  $bytes = [Text.Encoding]::UTF8.GetBytes($payload)
  $Socket.SendAsync([ArraySegment[byte]]::new($bytes), [System.Net.WebSockets.WebSocketMessageType]::Text, $true, [Threading.CancellationToken]::None).GetAwaiter().GetResult() | Out-Null
  while ($true) {
    $message = Receive-CdpMessage $Socket
    if ($message.id -eq $id) {
      if ($message.error) { throw "CDP $Method failed: $($message.error | ConvertTo-Json -Compress)" }
      return $message.result
    }
  }
}

function Invoke-Js([System.Net.WebSockets.ClientWebSocket]$Socket, [string]$Expression, [bool]$AwaitPromise = $true) {
  $result = Invoke-Cdp $Socket 'Runtime.evaluate' @{
    expression = $Expression
    awaitPromise = $AwaitPromise
    returnByValue = $true
    userGesture = $true
  }
  if ($result.exceptionDetails) {
    throw "Browser JavaScript failed: $($result.exceptionDetails.text) $($result.exceptionDetails.exception.description)"
  }
  return $result.result.value
}

$chrome = Start-Process -FilePath $ChromePath -WindowStyle Hidden -PassThru -ArgumentList @(
  '--headless=new', '--disable-gpu-sandbox', '--no-first-run', '--no-default-browser-check',
  "--remote-debugging-port=$Port", "--user-data-dir=$profileDir", '--window-size=540,960',
  "http://localhost:$EditorPort/phase1c.html"
)

try {
  $targets = $null
  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    try {
      $targets = Invoke-RestMethod "http://127.0.0.1:$Port/json"
      if ($targets) { break }
    } catch {}
    Start-Sleep -Milliseconds 500
  }
  $target = $targets | Where-Object { $_.url -like '*phase1c.html*' } | Select-Object -First 1
  if (-not $target) { throw 'Phase 1C Chrome target did not start' }

  $socket = [System.Net.WebSockets.ClientWebSocket]::new()
  $socket.ConnectAsync([Uri]$target.webSocketDebuggerUrl, [Threading.CancellationToken]::None).GetAwaiter().GetResult()
  Invoke-Cdp $socket 'Page.enable' | Out-Null
  Invoke-Cdp $socket 'Runtime.enable' | Out-Null
  Invoke-Cdp $socket 'Browser.setDownloadBehavior' @{ behavior = 'allow'; downloadPath = $downloadDir; eventsEnabled = $true } | Out-Null

  for ($attempt = 0; $attempt -lt 120; $attempt++) {
    if ((Invoke-Js $socket 'Boolean(window.phase1c?.ready)' $false) -eq $true) { break }
    Start-Sleep -Milliseconds 250
  }

  $scene = Get-Content -Raw (Join-Path $fixtureDir 'scene.json') | ConvertFrom-Json
  $tone = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $repo 'artifacts/motion-phase1c/assets/tone.wav')))
  $scene.assets += [pscustomobject]@{ id = 'phase1c-tone'; kind = 'audio'; url = "data:audio/wav;base64,$tone" }
  $scene | Add-Member -Force NoteProperty bgm ([pscustomobject]@{ asset_id = 'phase1c-tone'; volume = 0.08 })

  if ($Fixture -eq 'short') {
    $video = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $repo 'artifacts/motion-phase1c/assets/moving-loop.mp4')))
    $videoUrl = "data:video/mp4;base64,$video"
    $asset = $scene.assets | Where-Object id -eq 'result-asset'
    $asset.kind = 'video'; $asset.url = $videoUrl; $asset.width = 270; $asset.height = 480
    $beat = $scene.beats | Where-Object id -eq 'result'
    $beat.visual.kind = 'video'
    foreach ($layer in $beat.layers) { if ($layer.role -eq 'background') { $layer.kind = 'video' } }
  }

  $sceneJson = $scene | ConvertTo-Json -Compress -Depth 100
  $loadResult = Invoke-Js $socket "window.phase1c.loadScene('$Fixture',$sceneJson)"
  $loadResult | ConvertTo-Json -Depth 20 | Set-Content -Encoding utf8 (Join-Path $outputDir 'browser-load.json')
  Write-Output "[$Fixture] loaded: $($loadResult.durationFrames) frames, $($loadResult.audioTracks) audio track(s)"

  $points = Get-Content -Raw (Join-Path $fixtureDir 'render-tree-contact-sheet.json') | ConvertFrom-Json
  $inspection = [ordered]@{}
  foreach ($property in $points.psobject.Properties) {
    $name = $property.Name
    $frame = [int]$property.Value.frame
    $inspection[$name] = Invoke-Js $socket "window.phase1c.renderAt($frame)"
    $shot = Invoke-Cdp $socket 'Page.captureScreenshot' @{
      format = 'png'; fromSurface = $true; captureBeyondViewport = $true
      clip = @{ x = 0; y = 0; width = 540; height = 960; scale = 1 }
    }
    [IO.File]::WriteAllBytes((Join-Path $outputDir ("preview-{0}.png" -f $name)), [Convert]::FromBase64String($shot.data))
    Write-Output "[$Fixture] captured $name at frame $frame"
  }
  $inspection | ConvertTo-Json -Depth 100 | Set-Content -Encoding utf8 (Join-Path $outputDir 'browser-inspection.json')

  # One settled representative from every beat. This complements the seven
  # motion-phase samples above with real pixels/state for every archetype in
  # each fixture, including the short fixture's injected moving video texture.
  $beatInspection = [ordered]@{}
  $cursor = 0
  $beatIndex = 0
  foreach ($beat in $scene.beats) {
    $dur = [Math]::Max(1, [Math]::Round(([double]$beat.duration_ms / 1000.0) * [double]$scene.fps))
    $frame = [int]($cursor + [Math]::Floor($dur / 2))
    $key = '{0:D2}-{1}-{2}' -f $beatIndex, $beat.id, $beat.archetype
    $beatInspection[$key] = Invoke-Js $socket "window.phase1c.renderAt($frame)"
    $shot = Invoke-Cdp $socket 'Page.captureScreenshot' @{
      format = 'png'; fromSurface = $true; captureBeyondViewport = $true
      clip = @{ x = 0; y = 0; width = 540; height = 960; scale = 1 }
    }
    [IO.File]::WriteAllBytes((Join-Path $outputDir ("beat-{0}.png" -f $key)), [Convert]::FromBase64String($shot.data))
    $cursor += $dur
    $beatIndex += 1
  }
  $beatInspection | ConvertTo-Json -Depth 100 | Set-Content -Encoding utf8 (Join-Path $outputDir 'browser-beat-inspection.json')
  Write-Output "[$Fixture] captured $beatIndex representative beat frames"

  if (-not $SkipExport) {
    $mp4Name = "phase1c-$Fixture.mp4"
    Invoke-Js $socket "window.phase1c.exportPromise=window.phase1c.exportMp4('$mp4Name',270,480).then(v=>(window.phase1c.exportResult=v)).catch(e=>(window.phase1c.exportError=e.stack||String(e))); 'started'" $false | Out-Null
    while ($true) {
      Start-Sleep -Seconds 5
      $state = Invoke-Js $socket '({progress:window.phase1c.progress,result:window.phase1c.exportResult,error:window.phase1c.exportError})' $false
      if ($state.error) { throw "MP4 export failed: $($state.error)" }
      if ($state.result) {
        $state.result | ConvertTo-Json -Depth 20 | Set-Content -Encoding utf8 (Join-Path $outputDir 'browser-export.json')
        Write-Output "[$Fixture] export complete: $($state.result.frames) frames in $([Math]::Round($state.result.exportMs / 1000, 2))s"
        break
      }
      Write-Output "[$Fixture] export progress: $($state.progress.completed)/$($state.progress.total)"
    }

    $mp4Path = Join-Path $outputDir $mp4Name
    for ($attempt = 0; $attempt -lt 60 -and -not (Test-Path $mp4Path); $attempt++) { Start-Sleep -Milliseconds 500 }
    if (-not (Test-Path $mp4Path)) { throw "Chrome did not download $mp4Name" }
    Write-Output "[$Fixture] saved $mp4Path"
  }
  (Invoke-Js $socket 'window.phase1c.console' $false) | ConvertTo-Json -Depth 20 | Set-Content -Encoding utf8 (Join-Path $outputDir 'browser-console.json')
} finally {
  if ($socket) { $socket.Dispose() }
  if ($chrome -and -not $chrome.HasExited) { Stop-Process -Id $chrome.Id -Force }
}
