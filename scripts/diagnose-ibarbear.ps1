<#
.SYNOPSIS
  Diagnóstico seguro (somente leitura) do iBarbear Studio 4.0.0-beta.9 contra
  projects/ibarbear/databases/(default), usando Application Default Credentials (ADC).

.SECURITY
  - NÃO solicita nem armazena arquivos JSON de chaves privadas.
  - NÃO altera IAM, regras, índices ou dados no Firestore.
  - NÃO concede acesso à conta compartilhada ais-sandbox, Owner ou Editor.
  - NÃO utiliza o banco Korte, ELECE ou Default Gemini Project.
#>

$ErrorActionPreference = "Stop"

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  iBarbear Studio 4.0.0-beta.9 — Diagnóstico Seguro (RO)" -ForegroundColor Cyan
Write-Host "  Alvo obrigatório: projects/ibarbear/databases/(default)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

# 1. Verificação de dependências
$deps = @(
  @{ Name = "node"; Cmd = "node"; Args = "--version"; Required = $true },
  @{ Name = "npm"; Cmd = "npm"; Args = "--version"; Required = $true },
  @{ Name = "gcloud"; Cmd = "gcloud"; Args = "--version"; Required = $true },
  @{ Name = "firebase"; Cmd = "firebase"; Args = "--version"; Required = $false },
  @{ Name = "java (recomendado JDK 25+ para Emulador)"; Cmd = "java"; Args = "-version"; Required = $false }
)

foreach ($d in $deps) {
  $found = Get-Command $d.Cmd -ErrorAction SilentlyContinue
  if ($null -eq $found) {
    if ($d.Required) {
      Write-Host "[ERRO] Dependência obrigatória ausente: $($d.Name)" -ForegroundColor Red
      exit 1
    } else {
      Write-Host "[AVISO] Dependência opcional ausente: $($d.Name)" -ForegroundColor Yellow
    }
  } else {
    Write-Host "[OK] $($d.Name) encontrado em $($found.Source)" -ForegroundColor Green
  }
}

# 2. Autenticação segura via Application Default Credentials (sem chave JSON)
Write-Host "`n[1/4] Verificando / configurando ADC segura para o projeto 'ibarbear'..." -ForegroundColor Cyan
$adcPath = Join-Path $env:APPDATA "gcloud\application_default_credentials.json"
if (-not (Test-Path $adcPath)) {
  Write-Host "Nenhuma credencial ADC local encontrada. Abrindo login oficial no navegador..." -ForegroundColor Yellow
  gcloud auth application-default login
} else {
  Write-Host "[OK] ADC local já configurada (arquivo mantido fora do repositório)." -ForegroundColor Green
}
gcloud auth application-default set-quota-project ibarbear

# 3. Confirmar região real do banco (default) — somente leitura
Write-Host "`n[2/4] Consultando metadados/região real de projects/ibarbear/databases/(default)..." -ForegroundColor Cyan
try {
  gcloud firestore databases describe --database="(default)" --project="ibarbear" --format="table(name,locationId,type,databaseEdition,freeTier)"
} catch {
  Write-Host "[AVISO] Não foi possível ler metadados via gcloud (verifique permissões IAM de leitura)." -ForegroundColor Yellow
}

# 4. Variáveis de ambiente apenas nesta sessão PowerShell (PostgreSQL preservado em produção)
Write-Host "`n[3/4] Executando npm run firebase:doctor e npm run firebase:diagnose (somente leitura)..." -ForegroundColor Cyan
$env:APP_ENV = "homologation"
$env:DATABASE_PROVIDER = "postgres"
$env:FIREBASE_PROJECT_ID = "ibarbear"
$env:FIRESTORE_DATABASE_ID = "(default)"
$env:FIREBASE_PLAN_MODE = "spark"
$env:FIREBASE_EDITION = "standard"
Remove-Item Env:FIRESTORE_EMULATOR_HOST -ErrorAction SilentlyContinue
Remove-Item Env:FIREBASE_CLIENT_EMAIL -ErrorAction SilentlyContinue
Remove-Item Env:FIREBASE_PRIVATE_KEY -ErrorAction SilentlyContinue

npm run firebase:doctor
$doctorExit = $LASTEXITCODE

npm run firebase:diagnose
$diagnoseExit = $LASTEXITCODE

Write-Host "`n[4/4] Resumo:" -ForegroundColor Cyan
Write-Host "  firebase:doctor   exit = $doctorExit"
Write-Host "  firebase:diagnose exit = $diagnoseExit"
Write-Host "  Nenhuma escrita real foi realizada no Firestore." -ForegroundColor Green

if ($diagnoseExit -ne 0) {
  Write-Host "`n[INFO] Se desejar rodar os 60 testes no Emulador oficial (Java JDK 25+):" -ForegroundColor Yellow
  Write-Host "       npm run test:emulator" -ForegroundColor Yellow
  exit $diagnoseExit
}
