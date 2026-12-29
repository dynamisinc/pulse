#!/usr/bin/env bash
# Step 1 of docs/PRODUCTION-LAUNCH.md, for Pulse and Cadence together. Run it in Azure Cloud Shell (Bash), as an Owner of the
# production subscription and an admin of both GitHub repositories:
#
#   bash setup-azure.sh <production subscription id>
#
# It turns on the Azure services, creates both resource groups and one deployment account for each, and creates the GitHub
# `production` environments with their secrets. New values are generated here and go straight to GitHub: none is printed or saved.
# It deploys nothing. Running it again is safe: whatever already exists is left alone.
set -uo pipefail

SHARED_SANDBOX='2a127d53-c9bf-471a-8196-3155eae6cb1b' # UAT's
LOCATION='centralus'
PULSE='dynamisinc/pulse'
CADENCE='dynamisinc/cadence'
SERVICES=(Web Sql Storage OperationalInsights Insights AlertsManagement Communication CognitiveServices)
TODO=()

say()  { printf '\n== %s\n' "$*"; }
stop() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
todo() { TODO+=("$*"); printf '  ! %s\n' "$*"; }
ask()  { local a=''; read -r -p "$1 Type yes to continue: " a; [ "$a" = 'yes' ]; }

SUB="${1:-}"
[[ "$SUB" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || stop 'Give the production subscription id: bash setup-azure.sh <id>'
[ "${SUB,,}" != "$SHARED_SANDBOX" ] || stop 'That is Shared SandBox, the UAT subscription.'
for tool in az gh jq openssl; do command -v "$tool" >/dev/null || stop "$tool is not installed. Use Azure Cloud Shell."; done

# --- Check everything before changing anything --------------------------------------
az account set --subscription "$SUB" || stop 'This Azure sign-in cannot see that subscription.'
SUB_NAME=$(az account show --query name -o tsv)
TENANT=$(az account show --query tenantId -o tsv)
ME=$(az ad signed-in-user show --query id -o tsv)
LOGIN=$(az ad signed-in-user show --query userPrincipalName -o tsv)
[ -n "$TENANT" ] && [ -n "$ME" ] && [ -n "$LOGIN" ] || stop 'Could not read who is signed in to Azure. Run az login, then try again.'
az role assignment list --assignee "$ME" --scope "/subscriptions/$SUB" --include-inherited --include-groups \
  --query '[].roleDefinitionName' -o tsv | grep -qx 'Owner' || stop "$LOGIN is not an Owner of $SUB_NAME."

gh auth status --hostname github.com >/dev/null 2>&1 || gh auth login --hostname github.com --git-protocol https --web || stop 'Not signed in to GitHub.'
for repo in "$PULSE" "$CADENCE"; do
  [ "$(gh api "repos/$repo" --jq .permissions.admin)" = 'true' ] || stop "This GitHub account is not an admin of $repo."
done

say "This will prepare production in: $SUB_NAME, as $LOGIN"
ask 'It creates accounts, resource groups and GitHub secrets, and deploys nothing.' || stop 'Nothing was changed.'

# --- Azure services and resource groups ---------------------------------------------
say 'Turning on Azure services (a few minutes)'
for s in "${SERVICES[@]}"; do az provider register --namespace "Microsoft.$s" --only-show-errors >/dev/null || todo "Could not turn on Microsoft.$s."; done
for s in "${SERVICES[@]}"; do
  state=''
  for _ in $(seq 60); do
    state=$(az provider show --namespace "Microsoft.$s" --query registrationState -o tsv)
    [ "$state" = 'Registered' ] && break
    sleep "${POLL_SECONDS:-10}"
  done
  if [ "$state" = 'Registered' ]; then echo "  Microsoft.$s is on"; else todo "Microsoft.$s is still '$state'. Run this script again later."; fi
done

say 'Creating resource groups'
for app in pulse cadence; do
  az group create -n "rg-$app-prod-centralus" -l "$LOCATION" --tags Environment=prod "Application=$app" ManagedBy=Bicep -o none \
    || stop "Could not create rg-$app-prod-centralus."
  echo "  rg-$app-prod-centralus"
done

# --- GitHub environments ------------------------------------------------------------
new_environment() { # repo
  local repo=$1 id branch='"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}'
  if gh api "repos/$repo/environments/production" >/dev/null 2>&1; then
    echo "  $repo already has one. Its protection rules were left as they are."
    return
  fi
  id=$(gh api user --jq .id)
  if printf '{"reviewers":[{"type":"User","id":%s}],%s}' "$id" "$branch" | gh api -X PUT "repos/$repo/environments/production" --input - >/dev/null 2>&1; then
    echo "  $repo: you approve every deployment"
  elif printf '{%s}' "$branch" | gh api -X PUT "repos/$repo/environments/production" --input - >/dev/null 2>&1; then
    echo "  $repo: created. Its GitHub plan does not offer approval before a deployment."
  else
    stop "Could not create the production environment in $repo."
  fi
  gh api -X POST "repos/$repo/environments/production/deployment-branch-policies" -f name=main >/dev/null \
    || todo "In $repo, Settings > Environments > production, allow only the main branch."
}
say 'Creating the GitHub production environments'
new_environment "$PULSE"
new_environment "$CADENCE"

# --- Secrets --------------------------------------------------------------------------
declare -A HAVE
for repo in "$PULSE" "$CADENCE"; do
  HAVE[$repo]=$(gh secret list --repo "$repo" --env production --json name --jq '.[].name') || stop "Could not list the secrets of $repo."
done
has() { grep -qx "$2" <<<"${HAVE[$1]}"; }
put() { # repo name value
  if has "$1" "$2"; then echo "  $1 $2: already set, left alone"; return; fi
  [ -n "$3" ] || stop "No value was made for $2."
  printf '%s' "$3" | gh secret set "$2" --repo "$1" --env production >/dev/null || stop "Could not set $2 in $1."
  echo "  $1 $2: set"
}
random() { openssl rand -hex 32; }

say 'Setting secrets'
for repo in "$PULSE" "$CADENCE"; do
  put "$repo" SQL_ADMIN_PASSWORD "Pw9_$(random)"
  put "$repo" JWT_SECRET_KEY "$(random)"
done
put "$CADENCE" GUEST_SIGNING_KEY "$(random)"
put "$PULSE" BOOTSTRAP_SECRET "$(random)"
put "$PULSE" SQL_ENTRA_ADMIN_LOGIN "$LOGIN"
put "$PULSE" SQL_ENTRA_ADMIN_OBJECT_ID "$ME"
staff() { printf '%s\n%s\n%s\n' "$(random)" "$(random)" "$(random)" | jq -cRn '[inputs] as $s
  | [["controller1","Exercise Controller"],["planner1","Exercise Planner"],["orgadmin1","Organization Admin"]] | to_entries
  | map({Username: .value[0], Secret: $s[.key], ExternalSubject: ("prod-" + .value[0]), DisplayName: .value[1]})'; }
put "$PULSE" STAFF_IDENTITY_ACCOUNTS_JSON "$(staff)"

# --- Deployment accounts --------------------------------------------------------------
deployment_account() { # app repo role...
  local app=$1 repo=$2 name="sp-$1-prod" scope="/subscriptions/$SUB/resourceGroups/rg-$1-prod-centralus" id sp password role
  shift 2
  if has "$repo" AZURE_CREDENTIALS; then echo "  $name: $repo already has AZURE_CREDENTIALS, left alone"; return; fi
  id=$(az ad app list --display-name "$name" --query "[?displayName=='$name'].appId | [0]" -o tsv)
  if [ -n "$id" ]; then
    ask "  $name already exists. It will get rights on rg-$app-prod-centralus and a new password." || { todo "$name was not set up."; return; }
  else
    id=$(az ad app create --display-name "$name" --sign-in-audience AzureADMyOrg --query appId -o tsv --only-show-errors)
    [ -n "$id" ] || { NEED_ADMIN=1; todo "$name could not be created."; return; }
  fi
  sp=$(az ad sp show --id "$id" --query id -o tsv 2>/dev/null)
  [ -n "$sp" ] || sp=$(az ad sp create --id "$id" --query id -o tsv --only-show-errors)
  [ -n "$sp" ] || { NEED_ADMIN=1; todo "$name has no service principal, and it could not be created."; return; }
  for role in "$@"; do
    az role assignment create --assignee-object-id "$sp" --assignee-principal-type ServicePrincipal --role "$role" --scope "$scope" -o none --only-show-errors \
      || { todo "$name did not get the role $role."; return; }
  done
  password=$(az ad app credential reset --id "$id" --append --display-name github-production --years 1 --query password -o tsv --only-show-errors)
  [ -n "$password" ] || { NEED_ADMIN=1; todo "$name could not be given a password."; return; }
  put "$repo" AZURE_CREDENTIALS "$(printf '%s' "$password" | jq -cRs --arg c "$id" --arg s "$SUB" --arg t "$TENANT" '{clientId: $c, clientSecret: ., subscriptionId: $s, tenantId: $t}')"
}
NEED_ADMIN=0
say 'Creating the deployment accounts'
deployment_account pulse "$PULSE" 'Contributor' 'User Access Administrator'
deployment_account cadence "$CADENCE" 'Contributor'

# --- Checks ---------------------------------------------------------------------------
say 'Checking'
sizes=$(az sql db list-editions -l "$LOCATION" --edition GeneralPurpose --query '[].name' -o tsv 2>/dev/null)
if [ -n "$sizes" ]; then echo '  Databases can be created in Central US'; else todo 'Azure lists no database sizes for this subscription in Central US. Ask Microsoft to allow SQL Database there.'; fi
if gh api "repos/$CADENCE/contents/infrastructure/parameters/prod.bicepparam" -H 'Accept: application/vnd.github.raw' | grep -qi "sqlEntraAdminObjectId = '$ME'"; then
  echo "  Cadence's database administrator is you"
else
  todo "Cadence's prod.bicepparam names a different database administrator. Yours: $LOGIN, $ME"
fi

say 'Result'
if [ "$NEED_ADMIN" = 1 ]; then
  cat <<TEXT
Your tenant does not let you create the deployment accounts. Send this to its administrator, then run this script again:

  Please register two applications in Microsoft Entra ID, sp-pulse-prod and sp-cadence-prod (single tenant, each with a
  service principal), and make $LOGIN an owner of both. They need no API permissions and no directory roles.

TEXT
fi
if [ "${#TODO[@]}" = 0 ]; then echo 'Done. Step 1 is complete.'; else echo 'Not finished:'; printf '  - %s\n' "${TODO[@]}"; exit 1; fi
