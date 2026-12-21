# Create platform/mosquitto/passwd with the three broker users
# (qalb_device, qalb_edge, qalb_backend). The file is git-ignored.
#
# mosquitto_passwd runs inside the eclipse-mosquitto image, so nothing needs
# to be installed locally except Docker. Passwords are read from these
# environment variables, or asked for when a variable is not set:
#   QALB_MQTT_DEVICE_PASSWORD, QALB_MQTT_EDGE_PASSWORD, QALB_MQTT_BACKEND_PASSWORD
#
# Usage (from platform\, or any directory):
#   .\scripts\make-mqtt-passwd.ps1
# Re-running replaces the file. Restart the broker afterwards:
#   docker compose restart mosquitto
$ErrorActionPreference = 'Stop'

$image = if ($env:MOSQUITTO_IMAGE) { $env:MOSQUITTO_IMAGE } else { 'eclipse-mosquitto:2' }
$mosquittoDir = (Resolve-Path (Join-Path $PSScriptRoot '..\mosquitto')).Path

function Get-MqttPassword([string]$user, [string]$variable) {
    $value = [Environment]::GetEnvironmentVariable($variable)
    if (-not $value) {
        $secure = Read-Host -AsSecureString "Password for $user"
        $value = [Runtime.InteropServices.Marshal]::PtrToStringAuto(
            [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
    }
    if (-not $value) { throw "A password for $user is required." }
    return $value
}

$devicePw = Get-MqttPassword 'qalb_device' 'QALB_MQTT_DEVICE_PASSWORD'
$edgePw = Get-MqttPassword 'qalb_edge' 'QALB_MQTT_EDGE_PASSWORD'
$backendPw = Get-MqttPassword 'qalb_backend' 'QALB_MQTT_BACKEND_PASSWORD'

$passwdPath = Join-Path $mosquittoDir 'passwd'
if (Test-Path $passwdPath -PathType Container) {
    throw "$passwdPath is a directory (Docker creates one when the broker starts before the password file exists). Remove it and run this script again."
}

$script = @'
set -e
rm -f /work/passwd
touch /work/passwd
chmod 0700 /work/passwd
mosquitto_passwd -b /work/passwd qalb_device "$DEVICE_PW"
mosquitto_passwd -b /work/passwd qalb_edge "$EDGE_PW"
mosquitto_passwd -b /work/passwd qalb_backend "$BACKEND_PW"
chown 1883:1883 /work/passwd 2>/dev/null || true
'@ -replace "`r", ''

# Passwords go to the container as environment variables, not command-line
# arguments, so they do not show up in the host's process list.
$env:DEVICE_PW = $devicePw
$env:EDGE_PW = $edgePw
$env:BACKEND_PW = $backendPw
try {
    docker run --rm -e DEVICE_PW -e EDGE_PW -e BACKEND_PW -v "${mosquittoDir}:/work" $image sh -c $script
    if ($LASTEXITCODE -ne 0) { throw "docker run failed with exit code $LASTEXITCODE" }
} finally {
    Remove-Item Env:DEVICE_PW, Env:EDGE_PW, Env:BACKEND_PW -ErrorAction SilentlyContinue
}

Write-Host "Wrote $passwdPath (users: qalb_device, qalb_edge, qalb_backend)."
Write-Host 'Restart the broker to load it: docker compose restart mosquitto'
