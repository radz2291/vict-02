param([ValidateSet('start','stop','status')][string]$Action = 'start')
$ErrorActionPreference = 'Stop'
$taskRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$localRoot = Join-Path $taskRoot '.hosted-local'
$toolsRoot = Join-Path $localRoot 'tools'
$pgRoot = Join-Path $toolsRoot 'embedded-pg/package/native'
$pgData = Join-Path $localRoot 'postgres-data'
$pgLog = Join-Path $localRoot 'postgres.log'
$pgPort = 55439
$archivePath = Join-Path $toolsRoot 'embedded-postgres-windows-x64-18.6.0-beta.19.tgz'
$sourceUrl = 'https://registry.npmjs.org/@embedded-postgres/windows-x64/-/windows-x64-18.6.0-beta.19.tgz'
$expectedSha512 = '7e9f1df1ffba59f2507ed5f40fe975bd44cb3f008de6196157f83f288e730c1c075119ad6baa61dff9097843958abb5b7333bfa4a425a8ce1c10b07673b4a9ed'
if (-not $pgData.StartsWith($taskRoot + [IO.Path]::DirectorySeparatorChar)) { throw 'Unsafe data path.' }
if ($Action -eq 'stop') {
  if (Test-Path -LiteralPath (Join-Path $pgData 'postmaster.pid')) {
    & (Join-Path $pgRoot 'bin/pg_ctl.exe') stop -D $pgData -m fast -w
    if ($LASTEXITCODE -ne 0) { throw 'Failed to stop owned PostgreSQL.' }
  }
  exit 0
}
if ($Action -eq 'status') {
  & (Join-Path $pgRoot 'bin/pg_ctl.exe') status -D $pgData
  exit $LASTEXITCODE
}
New-Item -ItemType Directory -Force -Path $toolsRoot | Out-Null
if (-not (Test-Path -LiteralPath (Join-Path $pgRoot 'bin/postgres.exe'))) {
  if (-not (Test-Path -LiteralPath $archivePath)) {
    & curl.exe --fail --location --silent --show-error --output $archivePath $sourceUrl
    if ($LASTEXITCODE -ne 0) { throw 'Official PostgreSQL download failed.' }
  }
  if ((Get-FileHash -LiteralPath $archivePath -Algorithm SHA512).Hash.ToLowerInvariant() -ne $expectedSha512) { throw 'PostgreSQL archive integrity mismatch.' }
  New-Item -ItemType Directory -Force -Path (Join-Path $toolsRoot 'embedded-pg') | Out-Null
  & tar.exe -xf $archivePath -C (Join-Path $toolsRoot 'embedded-pg')
  if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL archive extraction failed.' }
}
if ((Get-FileHash -LiteralPath $archivePath -Algorithm SHA512).Hash.ToLowerInvariant() -ne $expectedSha512) { throw 'PostgreSQL archive integrity mismatch.' }
if (-not (Test-Path -LiteralPath (Join-Path $pgData 'PG_VERSION'))) {
  & (Join-Path $pgRoot 'bin/initdb.exe') -D $pgData -U vict --auth-host=trust --auth-local=trust --encoding=UTF8 --locale=C
  if ($LASTEXITCODE -ne 0) { throw 'Owned PostgreSQL initialization failed.' }
}
$openssl = 'C:/Program Files/Git/usr/bin/openssl.exe'
$cert = Join-Path $pgData 'server.crt'
if (-not (Test-Path -LiteralPath $cert) -and (Test-Path -LiteralPath $openssl)) {
  $certificateProcess = Start-Process -FilePath $openssl -ArgumentList @('req','-x509','-newkey','rsa:2048','-nodes','-keyout',('"'+(Join-Path $pgData 'server.key')+'"'),'-out',('"'+$cert+'"'),'-days','7','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1') -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $localRoot 'openssl-progress.log')
  $certificateProcess.WaitForExit()
  if ($certificateProcess.ExitCode -ne 0) { throw 'Local test certificate generation failed.' }
}
if ((Test-Path -LiteralPath $cert) -and -not (Select-String -LiteralPath (Join-Path $pgData 'postgresql.conf') -Pattern '^ssl = on$' -Quiet)) {
  Add-Content -LiteralPath (Join-Path $pgData 'postgresql.conf') -Value "`nssl = on`nssl_cert_file = 'server.crt'`nssl_key_file = 'server.key'" -Encoding ascii
}
if (-not (Test-Path -LiteralPath (Join-Path $pgData 'postmaster.pid'))) {
  $listener = Get-NetTCPConnection -LocalPort $pgPort -State Listen -ErrorAction SilentlyContinue
  if ($listener) { throw 'Qualification port already in use; refusing to touch its process.' }
  $proc = Start-Process -FilePath (Join-Path $pgRoot 'bin/pg_ctl.exe') -ArgumentList @('start','-D',('"'+$pgData+'"'),'-l',('"'+$pgLog+'"'),'-w','-o',('"-h 127.0.0.1 -p '+$pgPort+'"')) -WindowStyle Hidden -PassThru
  $proc.WaitForExit()
  if ($proc.ExitCode -ne 0) { throw 'Owned PostgreSQL start failed; inspect local log.' }
}
if (Test-Path -LiteralPath $cert) {
  & (Join-Path $pgRoot 'bin/pg_ctl.exe') reload -D $pgData
  if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL TLS configuration reload failed.' }
}
$version = (& (Join-Path $pgRoot 'bin/postgres.exe') --version) -join ''
$evidence = [ordered]@{ source = $sourceUrl; version = $version; archiveSha256 = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant(); host = '127.0.0.1'; port = $pgPort; database = 'postgres'; dataDirectory = $pgData; testCertificate = $cert; cleanup = 'local-postgres.ps1 stop (retains disposable owned data for review)' }
$evidence | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $taskRoot 'docs/hosted-vercel/evidence/postgres-environment.json') -Encoding utf8
Write-Output 'Local PostgreSQL ready; test URL: postgresql://vict@127.0.0.1:55439/postgres'
