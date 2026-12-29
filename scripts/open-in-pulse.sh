#!/usr/bin/env bash
# Turns on "Open in Pulse": staff signed in to Cadence open their Pulse exercise without signing in again (#529).
# In Azure Cloud Shell (Bash), as someone who can change both web apps and is an admin of both GitHub repositories:
#
#   bash open-in-pulse.sh uat
#   bash open-in-pulse.sh production <production subscription id>
#   add  check  at the end to see whether it is on in both apps, and stays on after Deploy Infrastructure. Changes nothing.
#   add  off  at the end to turn it off again, for example because the private key may have leaked
#
# It makes a new key pair, gives the private half to Cadence and the public half to Pulse, and keeps both in GitHub so that a
# later Deploy Infrastructure does not undo it. The private key is never shown. Running it again replaces the key.
# EXCEPT WITH check, IT RESTARTS BOTH APIs: never during an exercise.
set -uo pipefail
umask 077

UAT_SUBSCRIPTION='2a127d53-c9bf-471a-8196-3155eae6cb1b' # Shared SandBox
stop() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
usage='Run it as: bash open-in-pulse.sh uat   or: bash open-in-pulse.sh production <subscription id>'

ENVIRONMENT="${1:-}"; shift || true
case "$ENVIRONMENT" in
  uat) SUB=$UAT_SUBSCRIPTION SHORT=uat TENANT=dynamiscobra.com PULSE_APP=app-pulse-api-uat-dynamis CADENCE_APP=app-cadence-api-uat ;;
  production)
    SUB="${1:-}"; shift || true
    [[ "$SUB" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || stop "$usage"
    [ "${SUB,,}" != "$UAT_SUBSCRIPTION" ] || stop 'That is Shared SandBox, the UAT subscription.'
    SHORT=prod TENANT=dynamis.com PULSE_APP=app-pulse-api-prod-dynamis CADENCE_APP=app-cadence-api-prod ;;
  *) stop "$usage" ;;
esac
MODE="${1:-on}"
case "$MODE" in on | off | check) ;; *) stop "$usage" ;; esac
PULSE_RG="rg-pulse-$SHORT-centralus" CADENCE_RG="rg-cadence-$SHORT-centralus"
PULSE_HOST="$PULSE_APP.azurewebsites.net" CADENCE_HOST="$CADENCE_APP.azurewebsites.net"
PULSE_REPO=dynamisinc/pulse CADENCE_REPO=dynamisinc/cadence

# --- Check everything before changing anything --------------------------------------
for tool in az gh jq openssl curl; do command -v "$tool" >/dev/null || stop "$tool is not installed. Use Azure Cloud Shell."; done
if ! az account set --subscription "$SUB" 2>/dev/null; then
  echo "This Azure sign-in cannot see the $ENVIRONMENT subscription. Sign in to the $TENANT directory:"
  az login --tenant "$TENANT" --use-device-code -o none && az account set --subscription "$SUB" || stop "Could not sign in to $TENANT."
fi
gh auth status --hostname github.com >/dev/null 2>&1 || gh auth login --hostname github.com --git-protocol https --web || stop 'Not signed in to GitHub.'
for repo in "$PULSE_REPO" "$CADENCE_REPO"; do
  [ "$(gh api "repos/$repo" --jq .permissions.admin)" = true ] || stop "This GitHub account is not an admin of $repo."
done

setting() { # web-app resource-group name
  az webapp config appsettings list -n "$1" -g "$2" --query "[?name=='$3'].value | [0]" -o tsv --only-show-errors
}
names_in() { # repo variables|secrets
  gh api "repos/$1/environments/$ENVIRONMENT/$2?per_page=100" --jq ".$2[].name"
}

if [ "$MODE" = check ]; then
  BAD=0
  verdict() { # result description
    if [ "$1" = 0 ]; then echo "  OK   $2"; else echo "  NO   $2"; BAD=1; fi
  }
  same() { [ -n "$2" ] && [ "${1,,}" = "${2,,}" ]; verdict $? "$3"; }
  printf '\nOpen in Pulse in %s:\n' "$ENVIRONMENT"
  key=$(setting "$PULSE_APP" "$PULSE_RG" CadenceSignOn__PublicKeys__0)
  # Pulse's half worked out from Cadence's, through a pipe: the private key is never shown or saved.
  half=$(setting "$CADENCE_APP" "$CADENCE_RG" Pulse__SignOn__PrivateKey | base64 -d 2>/dev/null \
    | openssl pkey -inform DER -pubout -outform DER 2>/dev/null | base64 -w0)
  same "$(setting "$PULSE_APP" "$PULSE_RG" CadenceLink__Enabled)" true 'the Cadence connection is on in Pulse'
  same "$(setting "$PULSE_APP" "$PULSE_RG" CadenceSignOn__Enabled)" true 'it is on in Pulse'
  same "$(setting "$CADENCE_APP" "$CADENCE_RG" Pulse__SignOn__Enabled)" true 'it is on in Cadence'
  base=$(setting "$CADENCE_APP" "$CADENCE_RG" Pulse__BaseUrl)
  same "${base%/}" "https://$PULSE_HOST" 'Cadence points at this Pulse'
  [ -n "$half" ] && [ "$half" = "$key" ]; verdict $? 'both apps hold halves of the same key'
  saved=$(gh api "repos/$PULSE_REPO/environments/$ENVIRONMENT/variables/CADENCE_SIGN_ON_PUBLIC_KEY" --jq .value 2>/dev/null)
  [ -n "$key" ] && [ "$saved" = "$key" ]; verdict $? 'GitHub has the same public key for the next Deploy Infrastructure of Pulse'
  names=$(names_in "$CADENCE_REPO" secrets 2>/dev/null)
  grep -qx PULSE_SIGN_ON_PRIVATE_KEY <<<"$names"; verdict $? 'GitHub has a private key for the next Deploy Infrastructure of Cadence'
  same "$(setting "$CADENCE_APP" "$CADENCE_RG" Email__Provider)" AzureCommunicationServices 'Cadence can email people to confirm their address'
  for address in "https://$PULSE_HOST/health" "https://$CADENCE_HOST/api/health/live"; do
    [ "$(curl -s -o /dev/null -m 30 -w '%{http_code}' "$address")" = 200 ]; verdict $? "$address answers"
  done
  [ "$BAD" = 0 ] || stop 'Something is not right: see the lines with NO.'
  printf '\nEverything is in place.\n'
  exit 0
fi

if [ "$MODE" = on ]; then
  link=$(setting "$PULSE_APP" "$PULSE_RG" CadenceLink__Enabled) || stop "Could not read the settings of $PULSE_APP."
  [ "${link,,}" = true ] || stop "The Cadence connection is off in $PULSE_APP (CadenceLink__Enabled). Turn it on first."
  base=$(setting "$CADENCE_APP" "$CADENCE_RG" Pulse__BaseUrl) || stop "Could not read the settings of $CADENCE_APP."
  [ "${base%/}" = "https://$PULSE_HOST" ] || stop "$CADENCE_APP points at '${base:-nothing}', not at https://$PULSE_HOST (Pulse__BaseUrl)."
  email=$(setting "$CADENCE_APP" "$CADENCE_RG" Email__Provider)
fi

printf '\nThis turns Open in Pulse %s in %s and restarts both APIs. Nobody should be running an exercise there.\n' "${MODE^^}" "${ENVIRONMENT^^}"
read -r -p 'Type yes to continue: ' answer
[ "$answer" = yes ] || stop 'Nothing was changed.'

WORK=$(mktemp -d) || stop 'Could not make a temporary folder.'
trap 'rm -rf "$WORK"' EXIT

# The values go through a file, so that the private key is never on a command line or in the output.
apply() { # web-app resource-group file
  az webapp config appsettings set -n "$1" -g "$2" --settings "@$3" -o none --only-show-errors || return 1
  echo "  $1: set"
}
wait_for() { # address
  printf '  Waiting for %s' "$1"
  sleep "${FIRST_WAIT_SECONDS:-30}" # the old process still answers at first
  for _ in $(seq 60); do
    if [ "$(curl -s -o /dev/null -m 15 -w '%{http_code}' "$1")" = 200 ]; then echo ' ready'; return; fi
    printf '.'; sleep "${POLL_SECONDS:-10}"
  done
  echo; stop "$1 did not answer within 10 minutes. Look at the web app in the Azure portal."
}

if [ "$MODE" = off ]; then
  # Pulse first: that is what refuses a leaked key.
  echo '{"CadenceSignOn__Enabled":"false","CadenceSignOn__PublicKeys__0":"","CadenceSignOn__PublicKeys__1":""}' > "$WORK/pulse.json"
  echo '{"Pulse__SignOn__Enabled":"false","Pulse__SignOn__PrivateKey":""}' > "$WORK/cadence.json"
  apply "$PULSE_APP" "$PULSE_RG" "$WORK/pulse.json" || stop 'Could not change Pulse. Open in Pulse is STILL ON.'
  LEFT=0
  apply "$CADENCE_APP" "$CADENCE_RG" "$WORK/cadence.json" || LEFT=1
  # Gone already is fine; still there is not, because Deploy Infrastructure would turn it on again.
  gh variable delete CADENCE_SIGN_ON_PUBLIC_KEY --repo "$PULSE_REPO" --env "$ENVIRONMENT" >/dev/null 2>&1
  gh secret delete PULSE_SIGN_ON_PRIVATE_KEY --repo "$CADENCE_REPO" --env "$ENVIRONMENT" >/dev/null 2>&1
  names=$(names_in "$PULSE_REPO" variables) || LEFT=1
  names+=$'\n'$(names_in "$CADENCE_REPO" secrets) || LEFT=1
  ! grep -qxE 'CADENCE_SIGN_ON_PUBLIC_KEY|PULSE_SIGN_ON_PRIVATE_KEY' <<<"$names" || LEFT=1
  wait_for "https://$PULSE_HOST/health"
  wait_for "https://$CADENCE_HOST/api/health/live"
  [ "$LEFT" = 0 ] || stop 'Pulse refuses new sign-ins from Cadence now, but not everything was cleaned up. Run this again.'
  printf '\nDone. Open in Pulse is off. Sessions that are already open last until they end.\n'
  exit 0
fi

openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$WORK/key.pem" 2>/dev/null \
  && openssl pkcs8 -topk8 -nocrypt -in "$WORK/key.pem" -outform DER -out "$WORK/private.der" \
  && openssl pkey -in "$WORK/key.pem" -pubout -outform DER -out "$WORK/public.der" \
  && base64 -w0 < "$WORK/private.der" > "$WORK/private" && base64 -w0 < "$WORK/public.der" > "$WORK/public" \
  && [ -s "$WORK/private" ] && [ -s "$WORK/public" ] || stop 'Could not make the key pair. Nothing was changed.'
jq -n --rawfile key "$WORK/public" '{CadenceSignOn__Enabled: "true", CadenceSignOn__PublicKeys__0: $key}' > "$WORK/pulse.json" \
  && jq -n --rawfile key "$WORK/private" '{Pulse__SignOn__Enabled: "true", Pulse__SignOn__PrivateKey: $key}' > "$WORK/cadence.json" \
  || stop 'Could not prepare the settings. Nothing was changed.'

again='Run this again: it starts over with a new key.'
gh secret set PULSE_SIGN_ON_PRIVATE_KEY --repo "$CADENCE_REPO" --env "$ENVIRONMENT" < "$WORK/private" >/dev/null || stop "Could not save the private key in $CADENCE_REPO. $again"
gh variable set CADENCE_SIGN_ON_PUBLIC_KEY --repo "$PULSE_REPO" --env "$ENVIRONMENT" < "$WORK/public" >/dev/null || stop "Could not save the public key in $PULSE_REPO. $again"
echo '  GitHub: both keys saved'
apply "$PULSE_APP" "$PULSE_RG" "$WORK/pulse.json" || stop "Could not change Pulse. $again"
apply "$CADENCE_APP" "$CADENCE_RG" "$WORK/cadence.json" || stop "Could not change Cadence. $again"
wait_for "https://$PULSE_HOST/health"
wait_for "https://$CADENCE_HOST/api/health/live"

printf '\nDone. Open in Pulse is on in %s.\n' "$ENVIRONMENT"
[ "${email,,}" = azurecommunicationservices ] \
  || echo "WARNING: $CADENCE_APP does not send email (Email__Provider is '${email:-not set}'), so nobody can verify their address, which Open in Pulse needs."
