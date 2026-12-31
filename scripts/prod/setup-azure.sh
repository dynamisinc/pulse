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
SERVICES=(Web Sql Storage OperationalInsights Insights AlertsManagement Communication CognitiveServices ManagedIdentity KeyVault Network)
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
    [ -n "$(gh api "repos/$repo/environments/production/deployment-branch-policies" --jq '.branch_policies[].name' 2>/dev/null)" ] \
      || todo "In $repo, Settings > Environments > production has no branch named. Allow only the main branch."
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
put() { # repo name value [replace]
  if [ "${4:-}" != replace ] && has "$1" "$2"; then echo "  $1 $2: already set, left alone"; return; fi
  [ -n "$3" ] || stop "No value was made for $2."
  printf '%s' "$3" | gh secret set "$2" --repo "$1" --env production >/dev/null || stop "Could not set $2 in $1."
  echo "  $1 $2: set"
}
random() { openssl rand -hex 32; }

# Cadence had a production environment before this script, with two secrets nobody can read back. Offer to replace them, but
# only while no production server uses them: afterwards a new value would lock the app out of its database.
replace_old() { # name
  local since servers
  since=$(gh secret list --repo "$CADENCE" --env production --json name,updatedAt --jq ".[] | select(.name == \"$1\") | .updatedAt[:10]")
  [ -n "$since" ] && [[ "$since" < '2026-12-29' ]] || return 0
  servers=$(az resource list -g rg-cadence-prod-centralus --query 'length(@)' -o tsv) || { todo "Could not check whether $1 is in use."; return 0; }
  if [ "$servers" != 0 ]; then echo "  $CADENCE $1: from $since, but servers exist, so it stays"; return 0; fi
  if ask "  $CADENCE $1 was set on $since, before this setup. No production server exists yet. Replace it with a new value?"; then
    HAVE[$CADENCE]=$(grep -vx "$1" <<<"${HAVE[$CADENCE]}")
  fi
}

say 'Setting secrets'
replace_old SQL_ADMIN_PASSWORD
replace_old JWT_SECRET_KEY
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
# Managed identities, so no right to register applications is needed and there is no password to renew: Azure trusts the
# GitHub `production` environment itself. They sit in their own group, where the accounts have no rights over themselves.
DEPLOY_GROUP='rg-deploy-prod-centralus'
deployment_account() { # app repo role...
  local app=$1 repo=$2 name="id-$1-prod" scope="/subscriptions/$SUB/resourceGroups/rg-$1-prod-centralus" principal client role owner ids
  shift 2
  if has "$repo" AZURE_CREDENTIALS; then todo "$repo production has an AZURE_CREDENTIALS secret that this script did not make."; fi
  az identity create -n "$name" -g "$DEPLOY_GROUP" -l "$LOCATION" -o none --only-show-errors || { todo "$name could not be created."; return; }
  principal=$(az identity show -n "$name" -g "$DEPLOY_GROUP" --query principalId -o tsv)
  client=$(az identity show -n "$name" -g "$DEPLOY_GROUP" --query clientId -o tsv)
  [ -n "$principal" ] && [ -n "$client" ] || { todo "$name could not be read."; return; }
  # GitHub names the environment in one of two ways, with or without ids, depending on the repository's age and settings.
  ids=$(gh api "repos/$repo" --jq '"\(.owner.login)@\(.owner.id)/\(.name)@\(.id)"')
  [ -n "$ids" ] || { todo "Could not read the ids of $repo."; return; }
  for owner in "github $repo" "github-ids $ids"; do
    az identity federated-credential create --name "${owner%% *}" --identity-name "$name" -g "$DEPLOY_GROUP" \
      --issuer https://token.actions.githubusercontent.com --subject "repo:${owner#* }:environment:production" \
      --audiences api://AzureADTokenExchange -o none --only-show-errors || { todo "$name does not trust $repo yet."; return; }
  done
  for role in "$@"; do
    az role assignment create --assignee-object-id "$principal" --assignee-principal-type ServicePrincipal --role "$role" --scope "$scope" -o none --only-show-errors \
      || { todo "$name did not get the role $role."; return; }
  done
  echo "  $name: $*"
  # Always written: they must match the subscription and account above, also after a run for another subscription.
  put "$repo" AZURE_CLIENT_ID "$client" replace
  put "$repo" AZURE_TENANT_ID "$TENANT" replace
  put "$repo" AZURE_SUBSCRIPTION_ID "$SUB" replace
}
say 'Creating the deployment accounts'
az group create -n "$DEPLOY_GROUP" -l "$LOCATION" --tags Environment=prod Application=deployment -o none || stop "Could not create $DEPLOY_GROUP."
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
if [ "${#TODO[@]}" = 0 ]; then echo 'Done. Step 1 is complete.'; else echo 'Not finished:'; printf '  - %s\n' "${TODO[@]}"; exit 1; fi
