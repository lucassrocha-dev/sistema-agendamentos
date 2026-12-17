# Instala o PostgreSQL 17 (instalador oficial EDB via winget, com verificação de hash pelo winget)
# com o servidor escutando SOMENTE em 127.0.0.1. Pasta de instalação e de dados configuráveis
# (ex.: -Prefix D:\PostgreSQL\17 -DataDir D:\PostgreSQL\data para usar outro disco).
# Precisa rodar como Administrador (o instalador cria o serviço do Windows "postgresql-17").
#
# Uso (PowerShell como Administrador):
#   powershell -ExecutionPolicy Bypass -File scripts\windows\install-postgres.ps1 -PasswordFile .secrets\postgres-admin.env
#
# O arquivo de senha (ignorado pelo Git) contém a linha PGADMIN_PASSWORD=<senha aleatória>.
param(
  [Parameter(Mandatory = $true)][string]$PasswordFile,
  [string]$Prefix = "$env:ProgramFiles\PostgreSQL\17",
  [string]$DataDir = "$env:ProgramFiles\PostgreSQL\17\data",
  [int]$Port = 5432,
  [string]$LogFile = ''
)
$ErrorActionPreference = 'Stop'
if ($LogFile) { Start-Transcript -Path $LogFile -Force | Out-Null }
try {
  $line = Get-Content -LiteralPath $PasswordFile | Where-Object { $_ -match '^PGADMIN_PASSWORD=' } | Select-Object -First 1
  if (-not $line) { throw 'PGADMIN_PASSWORD não encontrado no arquivo de senha' }
  $pw = $line.Substring('PGADMIN_PASSWORD='.Length)
  if ($pw -notmatch '^[A-Za-z0-9]{24,}$') { throw 'Senha em formato inesperado (use só letras e números, 24+ caracteres)' }

  if (-not (Test-Path "$Prefix\bin\postgres.exe")) {
    $winget = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\winget.exe'
    if (-not (Test-Path $winget)) { $winget = 'winget' }
    $override = "--mode unattended --unattendedmodeui none --prefix `"$Prefix`" --datadir `"$DataDir`" " +
      "--superpassword $pw --serverport $Port --servicename postgresql-17 " +
      "--enable-components server,commandlinetools --disable-components pgAdmin,stackbuilder"
    Write-Output "Instalando PostgreSQL 17 em $Prefix (dados em $DataDir)..."
    & $winget install --id PostgreSQL.PostgreSQL.17 --exact --source winget --silent `
      --accept-package-agreements --accept-source-agreements --override $override
    if ($LASTEXITCODE -ne 0) { throw "winget terminou com código $LASTEXITCODE" }
  } else {
    Write-Output "PostgreSQL já presente em $Prefix — pulando instalação."
  }
  if (-not (Test-Path "$DataDir\postgresql.conf")) { throw "postgresql.conf não encontrado em $DataDir" }

  # Escutar só no loopback IPv4.
  $conf = "$DataDir\postgresql.conf"
  $text = Get-Content -LiteralPath $conf -Raw
  $text = [regex]::Replace($text, "(?m)^\s*#?\s*listen_addresses\s*=.*$", "listen_addresses = '127.0.0.1'`t# somente local (sistema-agendamentos)")
  $text = [regex]::Replace($text, "(?m)^\s*#?\s*password_encryption\s*=.*$", "password_encryption = scram-sha-256")
  Set-Content -LiteralPath $conf -Value $text -Encoding ascii -NoNewline

  # pg_hba: apenas conexões locais com SCRAM (remove qualquer linha que aceite outras redes).
  $hba = "$DataDir\pg_hba.conf"
  $hbaLines = @(
    '# TYPE  DATABASE        USER            ADDRESS                 METHOD',
    '# sistema-agendamentos: somente loopback, autenticação SCRAM-SHA-256',
    'host    all             all             127.0.0.1/32            scram-sha-256',
    'host    all             all             ::1/128                 scram-sha-256'
  )
  Copy-Item -LiteralPath $hba -Destination "$hba.original" -Force
  Set-Content -LiteralPath $hba -Value $hbaLines -Encoding ascii

  Restart-Service -Name 'postgresql-17'
  Start-Sleep -Seconds 3
  Get-Service -Name 'postgresql-17' | Format-Table Name, Status, StartType -AutoSize
  Get-NetTCPConnection -LocalPort $Port -State Listen | Format-Table LocalAddress, LocalPort, OwningProcess -AutoSize
  Get-NetFirewallApplicationFilter -ErrorAction SilentlyContinue |
    Where-Object { $_.Program -like '*PostgreSQL*' } | ForEach-Object { "Regra de firewall encontrada: $($_.Program)" }
  Write-Output 'INSTALL_OK'
} catch {
  Write-Output "INSTALL_FAILED: $($_.Exception.Message)"
  exit 1
} finally {
  if ($LogFile) { Stop-Transcript | Out-Null }
}
