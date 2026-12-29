#!/usr/bin/env bash
# After Deploy Infrastructure has created production's servers (docs/PRODUCTION-LAUNCH.md, steps 2 and 4). In Azure Cloud Shell (Bash):
#
#   bash finish-setup.sh <production subscription id>
#
# 1. Copies each app's database connection and website token from Azure to its GitHub `production` environment, unseen.
# 2. Says which DNS records to set and, once they are right, connects the addresses to the websites.
# It can be run again: after the second server deployment, and after the DNS change.
set -uo pipefail

SUB="${1:-}"
stop() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
[[ "$SUB" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || stop 'Give the production subscription id: bash finish-setup.sh <id>'
[ "${SUB,,}" != '2a127d53-c9bf-471a-8196-3155eae6cb1b' ] || stop 'That is Shared SandBox, the UAT subscription.'
az account set --subscription "$SUB" || stop 'This Azure sign-in cannot see that subscription.'
gh auth status --hostname github.com >/dev/null 2>&1 || gh auth login --hostname github.com --git-protocol https --web || stop 'Not signed in to GitHub.'

put() { # repo name value
  printf '%s' "$3" | gh secret set "$2" --repo "$1" --env production >/dev/null || stop "Could not set $2 in $1."
  echo "  $2: set"
}

LEFT=0
connect() { # site resource-group site-host address
  local site=$1 rg=$2 host=$3 address=$4 target
  target=$(dig +short CNAME "$address" | sed 's/\.$//')
  if [ "${target,,}" != "${host,,}" ]; then
    echo "  DNS, only after the apps are deployed (step 3 of the launch steps): set the CNAME of $address to $host (now: ${target:-none}), then run this again."
    LEFT=1
  elif az staticwebapp hostname set -n "$site" -g "$rg" --hostname "$address" -o none --only-show-errors; then
    echo "  https://$address is connected. Azure adds the certificate, which can take a while."
  else
    echo "  Could not connect $address. Wait a few minutes and run this again."
    LEFT=1
  fi
}

finish() { # app repo web-app address...
  local app=$1 repo=$2 web=$3 rg="rg-$1-prod-centralus" site="stapp-$1-prod" connection token host address
  printf '\n== %s\n' "$app"
  host=$(az staticwebapp show -n "$site" -g "$rg" --query defaultHostname -o tsv 2>/dev/null)
  if [ -z "$host" ]; then echo "  Its servers do not exist yet. Run Deploy Infrastructure first."; LEFT=1; return; fi

  connection=$(az webapp config appsettings list -n "$web" -g "$rg" --query "[?name=='ConnectionStrings__DefaultConnection'].value | [0]" -o tsv)
  [[ "$connection" == *"sql-$app-prod-dynamis."* ]] || stop "$web has no connection to the production database."
  put "$repo" AZURE_SQL_CONNECTION_STRING "$connection"
  token=$(az staticwebapp secrets list -n "$site" -g "$rg" --query properties.apiKey -o tsv)
  [ -n "$token" ] || stop "Could not read the token of $site."
  put "$repo" AZURE_STATIC_WEB_APPS_API_TOKEN "$token"

  for address in "${@:4}"; do connect "$site" "$rg" "$host" "$address"; done
}
finish pulse dynamisinc/pulse app-pulse-api-prod-dynamis pulse.cobrasoftware.com rehearsal.pulse.cobrasoftware.com rehearsal2.pulse.cobrasoftware.com
finish cadence dynamisinc/cadence app-cadence-api-prod cadence.cobrasoftware.com

if [ "$LEFT" = 0 ]; then printf '\nDone.\n'; else printf '\nNot finished yet: see above.\n'; exit 1; fi
