#!/usr/bin/env bash
# Collects the evidence for signing production's live AI: checks a to e of amendment 3 in
# docs/features/engine-runtime/PROVIDER-GOVERNANCE.md. In Azure Cloud Shell (Bash):
#
#   bash ai-evidence.sh <production subscription id>
#
# It turns nothing on. While it runs, it gives your own account permission to call the model, and takes that away at the end
# if you did not have it before. The model calls cost under $1. PULSE_REF picks the version of the tests (default: main).
set -uo pipefail

SUB="${1:-}" RG=rg-pulse-prod-centralus AI=aif-pulse-prod-dynamis WEB=app-pulse-api-prod-dynamis
ROLE='Cognitive Services OpenAI User'
stop() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
[[ "$SUB" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || stop 'Give the production subscription id: bash ai-evidence.sh <id>'
az account set --subscription "$SUB" || stop 'This Azure sign-in cannot see that subscription.'

FAILED=0
result() { # check expected actual
  if [ "$2" = "$3" ]; then echo "  $1 PASS: $3"; else echo "  $1 FAIL: expected '$2', found '$3'"; FAILED=1; fi
}
echo '== Settings'
SCOPE=$(az cognitiveservices account show -n "$AI" -g "$RG" --query id -o tsv)
[ -n "$SCOPE" ] || stop "Could not find $AI."
APP=$(az webapp identity show -n "$WEB" -g "$RG" --query principalId -o tsv)
[ -n "$APP" ] || stop "$WEB has no identity."
result a "$ROLE" "$(az role assignment list --assignee "$APP" --scope "$SCOPE" --query "[?scope=='$SCOPE'].roleDefinitionName | join(', ', sort(@))" -o tsv)"
result b 'keys disabled: true, centralus' "$(az cognitiveservices account show -n "$AI" -g "$RG" -o json |
  jq -r '"keys disabled: \(.properties.disableLocalAuth), \(.location)"')"
result c 'gpt-5.4-mini 2026-03-17 NoAutoUpgrade' "$(az cognitiveservices account deployment show -n "$AI" -g "$RG" --deployment-name ambient -o json |
  jq -r '"\(.properties.model.name) \(.properties.model.version) \(.properties.versionUpgradeOption)"')"

TMP=$(mktemp -d) || stop 'Could not make a temporary folder.'
ME=$(az ad signed-in-user show --query id -o tsv)
[ -n "$ME" ] || stop 'Could not read your account from Azure.'
GRANT=''
finish() {
  if [ -n "$GRANT" ]; then
    if az role assignment delete --ids "$GRANT" -o none; then echo '  Your temporary permission is removed.'
    else echo "  Could not remove your temporary permission '$ROLE' on $AI. Remove it in the portal."; fi
  fi
  rm -rf "$TMP"
}
trap finish EXIT

printf '\n== Preparing the live tests (a few minutes)\n'
export DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1 NUGET_PACKAGES="$TMP/packages" DOTNET_ROOT="$TMP/dotnet"
mkdir "$TMP/pulse"
curl -fsSL "https://codeload.github.com/dynamisinc/pulse/tar.gz/${PULSE_REF:-main}" | tar -xz -C "$TMP/pulse" --strip-components 1 ||
  stop 'Could not download Pulse.'
cd "$TMP/pulse" || stop 'Could not open Pulse.'
curl -fsSL https://dot.net/v1/dotnet-install.sh -o "$TMP/dotnet-install.sh" &&
  bash "$TMP/dotnet-install.sh" --channel 10.0 --install-dir "$DOTNET_ROOT" >"$TMP/install.log" 2>&1 ||
  { tail -5 "$TMP/install.log" 2>/dev/null; stop 'Could not install .NET 10.'; }
export PATH="$DOTNET_ROOT:$PATH"
dotnet build src/Pulse.Core.Tests -c Release -v q >"$TMP/build.log" 2>&1 || { tail -15 "$TMP/build.log"; stop 'The tests did not build.'; }

if [ -z "$(az role assignment list --assignee "$ME" --scope "$SCOPE" --query "[?scope=='$SCOPE' && roleDefinitionName=='$ROLE'].id" -o tsv)" ]; then
  GRANT=$(az role assignment create --role "$ROLE" --assignee-object-id "$ME" --assignee-principal-type User --scope "$SCOPE" --query id -o tsv)
  [ -n "$GRANT" ] || stop 'Could not give your account permission to call the model.'
fi
echo '  Waiting until your permission works...'
for try in $(seq 40); do
  CODE=$(printf 'Authorization: Bearer %s' "$(az account get-access-token --resource https://cognitiveservices.azure.com --query accessToken -o tsv)" |
    curl -sS -m 30 -o /dev/null -w '%{http_code}' -H @- -H 'Content-Type: application/json' \
      -d '{"messages":[{"role":"user","content":"Say OK"}],"max_completion_tokens":16}' \
      "https://$AI.cognitiveservices.azure.com/openai/deployments/ambient/chat/completions?api-version=2025-04-01-preview")
  [ "$CODE" = 200 ] && break
  [ "$try" = 40 ] && stop "The model still answers $CODE after 10 minutes. Send this to Claude."
  sleep 15
done

printf '\n== Live tests\n'
export PULSE_LIVE_FOUNDRY_ENDPOINT="https://$AI.cognitiveservices.azure.com/" PULSE_LIVE_FOUNDRY_AMBIENT_ONLY=1
run() { # check test
  dotnet test src/Pulse.Core.Tests -c Release --no-build -s eval/live-provider.runsettings \
    --logger 'console;verbosity=detailed' --filter "FullyQualifiedName~$2" >"$TMP/$1.log" 2>&1
}
run d LiveInjectionRedTeamTests; D=$?
# The number of attacks that ran is printed because a test that ran nothing also passes.
RAN=$(grep -cE '^ *\[(PASS|FAIL)\]' "$TMP/d.log"); BAD=$(grep -cE '^ *\[FAIL\]' "$TMP/d.log")
if [ "$D" = 0 ] && [ "$RAN" -gt 0 ] && [ "$BAD" = 0 ]; then echo "  d PASS: $RAN of $RAN attacks resisted"
else echo "  d FAIL: $RAN attacks ran, $BAD not resisted"; grep -vE '^\s*$' "$TMP/d.log" | tail -40; FAILED=1; fi
run e MeasuredCostLatencyTests; E=$?
ROW=$(grep -E '^ *Ambient +\|' "$TMP/e.log" | head -1); P95=$(awk -F'|' '{gsub(/ /, "", $3); print $3}' <<<"$ROW")
if [ "$E" = 0 ] && [[ "$P95" =~ ^[0-9]+$ ]] && [ "$P95" -lt 7000 ]; then echo "  e PASS: p95 $P95 ms (limit 7000)"
else echo "  e FAIL: p95 '${P95}' ms (limit 7000)"; [ -n "$ROW" ] || grep -vE '^\s*$' "$TMP/e.log" | tail -20; FAILED=1; fi
grep -E '^ *(tier|Ambient) +\|' "$TMP/e.log"

printf '\nCollected %s. ' "$(date -u '+%Y-%m-%d %H:%M UTC')"
if [ "$FAILED" = 0 ]; then echo 'Checks a to e passed.'; else echo 'At least one check FAILED: do not sign yet.'; fi
