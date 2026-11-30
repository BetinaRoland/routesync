# One command for the whole college data load. Run from the tools folder in PowerShell:
#
#   .\load_all.ps1                     builds data, finds coordinates, then shows the preview. Writes NOTHING.
#   .\load_all.ps1 -Approve            same, then writes, assigns drivers, activates eligible records, creates allocations.
#   .\load_all.ps1 -Approve -DeployRules   also publishes firestore.rules and firestore.indexes.json
#
# Needs: data\private\students.csv, your service account key, Node 18+, Python 3.
# Options: -Key "C:\keys\routesync-key.json"   -SkipGeocode (reuse earlier lookups)
param(
  [string]$Key = "C:\keys\routesync-key.json",
  [string]$DatabaseUrl = "https://routesync-94a88-default-rtdb.asia-southeast1.firebasedatabase.app",
  [string]$Project = "routesync-94a88",
  [switch]$Approve, [switch]$SkipGeocode, [switch]$DeployRules
)
$ErrorActionPreference = 'Stop'
$tools = $PSScriptRoot; $root = Split-Path -Parent $tools
function Step([string]$name, [scriptblock]$body) {
  Write-Host "`n=== $name" -ForegroundColor Cyan
  & $body
  if ($LASTEXITCODE -ne 0) { throw "STOPPED: '$name' failed (exit $LASTEXITCODE). Fix it and run again; finished steps are skipped or resumed." }
}
if (-not (Test-Path $Key)) { throw "Service account key not found at $Key. Use -Key ""path""." }
if (-not (Test-Path "$root\data\private\students.csv")) { throw "Missing data\private\students.csv" }
$env:GOOGLE_APPLICATION_CREDENTIALS = $Key
$env:DATABASE_URL = $DatabaseUrl
Set-Location $tools
if (-not (Test-Path "$tools\node_modules")) { Step "npm install" { npm install } }
Step "Build import data" { python "$root\tools\prepare_college_data.py" | Out-Null }
if (-not $SkipGeocode) {
  Step "Find boarding point coordinates (about 10 minutes, resumes if interrupted)" { node geocode_boarding_points.js geocode }
  Step "Road distances, stop order and route geometry (about 6 minutes)" { node geocode_boarding_points.js roads }
}
Step "Dry run (writes nothing)" { node import_college_data.js }
if (-not $Approve) {
  Write-Host "`nPreview finished. Nothing was written. Review it, fill data\import_ready\bus_driver_assignments_TO_FILL.csv, then run: .\load_all.ps1 -Approve -SkipGeocode" -ForegroundColor Yellow
  return
}
if ($DeployRules) { Step "Deploy Firestore rules and indexes" { Set-Location $root; firebase deploy --only firestore:rules,firestore:indexes --project $Project; Set-Location $tools } }
Step "Write records (inactive) and verify" { node import_college_data.js --write }
Step "Assign default drivers" { node import_college_data.js --drivers --write }
Step "Activate eligible boarding points, routes and buses" { node import_college_data.js --activate --approve-eligible }
Step "Create allocations that pass every check" { node import_college_data.js --allocations activate --write }
Write-Host "`nDone. Open data\import_runs\<latest>\manifest.json for counts. Records that failed a check stay inactive and were listed above." -ForegroundColor Green
