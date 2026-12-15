$ErrorActionPreference = 'Stop'

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$MobileDir = Join-Path $RepoRoot 'mobile'
$AndroidDir = Join-Path $MobileDir 'android'

if (Test-Path 'D:\Android\jdk-21\bin\javac.exe') {
    $env:JAVA_HOME = 'D:\Android\jdk-21'
} elseif (-not $env:JAVA_HOME) {
    throw 'JAVA_HOME is not set and D:\Android\jdk-21 was not found.'
}

if (Test-Path 'D:\Android\SDK') {
    $env:ANDROID_HOME = 'D:\Android\SDK'
    $env:ANDROID_SDK_ROOT = 'D:\Android\SDK'
}

$env:PATH = "$env:JAVA_HOME\bin;$env:ANDROID_HOME\platform-tools;$env:PATH"

Write-Host "==> Building mobile web bundle..." -ForegroundColor Cyan
Push-Location $MobileDir
try {
    npm run build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    Write-Host "==> Syncing Capacitor Android project..." -ForegroundColor Cyan
    npx cap sync android
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

Write-Host "==> Building Android Debug APK..." -ForegroundColor Cyan
Push-Location $AndroidDir
try {
    & .\gradlew.bat assembleDebug
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

$ApkPath = Join-Path $AndroidDir 'app\build\outputs\apk\debug\app-debug.apk'
if (-not (Test-Path $ApkPath)) {
    throw "APK not found at $ApkPath"
}

Write-Host "==> Installing APK to connected Android device..." -ForegroundColor Cyan
adb install -r $ApkPath
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host "==> Launching CAN Do Companion..." -ForegroundColor Green
adb shell monkey -p io.cando.companion -c android.intent.category.LAUNCHER 1 | Out-Null
Write-Host "Done! Installed $ApkPath" -ForegroundColor Green
