#!/usr/bin/env bash
# Sets up the automatic exercise addresses, https://<name>.<domain> (#679): what Deploy Infrastructure cannot do itself. In Azure
# Cloud Shell (Bash), as an Owner of the subscription and an admin of the GitHub repository:
#
#   bash setup.sh uat prepare
#   bash setup.sh production <production subscription id> prepare
#
#   prepare      after Deploy Infrastructure at stage 'prepare': connects the renewal job, and lists the DNS records to add
#   certificate  after the DNS records are added: starts the daily renewal job, which gets the first certificate
#   finish       after stage 'serve': turns on the daily check of what visitors get
#   check        shows what is in place and what is not. Changes nothing.
#
# The order, with what to look at between the steps: docs/features/exercise-isolation/EXERCISE-SITES-RUNBOOK.md
# It restarts nothing, and running a step again is safe.
set -uo pipefail

UAT_SUBSCRIPTION='2a127d53-c9bf-471a-8196-3155eae6cb1b' # Shared SandBox
REPO=dynamisinc/pulse
REGISTERED=cobrasoftware.com # the domain at the registrar
stop() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
usage='Run it as: bash setup.sh uat prepare|certificate|finish|check   or: bash setup.sh production <subscription id> prepare|certificate|finish|check'

ENVIRONMENT="${1:-}"; shift || true
case "$ENVIRONMENT" in
  uat) SUB=$UAT_SUBSCRIPTION SHORT=uat TENANT=dynamiscobra.com DOMAIN=pulse-uat.cobrasoftware.com ;;
  production)
    SUB="${1:-}"; shift || true
    [[ "$SUB" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || stop "$usage"
    [ "${SUB,,}" != "$UAT_SUBSCRIPTION" ] || stop 'That is Shared SandBox, the UAT subscription.'
    SHORT=prod TENANT=dynamis.com DOMAIN=pulse.cobrasoftware.com ;;
  *) stop "$usage" ;;
esac
MODE="${1:-}"
case "$MODE" in prepare | certificate | finish | check) ;; *) stop "$usage" ;; esac
GROUP="rg-pulse-$SHORT-centralus" APP="app-pulse-sites-$SHORT-dynamis" API="app-pulse-api-$SHORT-dynamis"
VAULT="kv-pulse-$SHORT-dynamis" IDENTITY="id-pulse-certificates-$SHORT" ZONE="_acme-challenge.$DOMAIN"
RENEWAL="exercise-sites-$SHORT" # the renewal job's own GitHub environment
SITE="certificate-check.$DOMAIN" # reserved, so it is never an exercise

# --- Sign in and read what is there -------------------------------------------------
for tool in az gh jq curl dig; do command -v "$tool" >/dev/null || stop "$tool is not installed. Use Azure Cloud Shell."; done
if ! az account set --subscription "$SUB" 2>/dev/null; then
  echo "This Azure sign-in cannot see the $ENVIRONMENT subscription. Sign in to the $TENANT directory:"
  az login --tenant "$TENANT" --use-device-code -o none && az account set --subscription "$SUB" || stop "Could not sign in to $TENANT."
fi
gh auth status --hostname github.com >/dev/null 2>&1 || gh auth login --hostname github.com --git-protocol https --web || stop 'Not signed in to GitHub.'
[ "$(gh api "repos/$REPO" --jq .permissions.admin)" = true ] || stop "This GitHub account is not an admin of $REPO."

az webapp show -n "$APP" -g "$GROUP" -o none --only-show-errors 2>/dev/null \
  || stop "$APP does not exist yet. Run Deploy Infrastructure with exerciseSitesStage = 'prepare' first."
target=$(az webapp show -n "$APP" -g "$GROUP" --query defaultHostName -o tsv)
proof=$(az webapp show -n "$APP" -g "$GROUP" --query customDomainVerificationId -o tsv)
servers=$(az network dns zone show -g "$GROUP" -n "$ZONE" --query nameServers -o tsv | sed 's/\.$//' | sort)
[ -n "$target" ] && [ -n "$proof" ] && [ -n "$servers" ] || stop "Could not read $APP or the DNS zone $ZONE."

# --- DNS, as the public sees it -----------------------------------------------------
lookup() { dig +short "$1" "$2" @1.1.1.1 | sed 's/\.$//; s/^"//; s/"$//' | sort; }
delegated() { [ "$(lookup NS "$ZONE")" = "$servers" ]; }
proven() { lookup TXT "asuid.$DOMAIN" | grep -qixF "$proof"; }
pointed() { lookup CNAME "$SITE" | grep -qixF "$target"; }
show_records() {
  local label="${DOMAIN%".$REGISTERED"}" server
  printf '\nAdd these records to %s at the registrar (GoDaddy: DNS > Add New Record). Change nothing that is there now.\n\n' "$REGISTERED"
  printf '  %-6s %-28s %s\n' Type Name Value
  for server in $servers; do printf '  %-6s %-28s %s\n' NS "_acme-challenge.$label" "$server"; done
  printf '  %-6s %-28s %s\n' TXT "asuid.$label" "$proof"
  printf '  %-6s %-28s %s\n' CNAME "*.$label" "$target"
}

case "$MODE" in
  check)
    BAD=0
    verdict() { if [ "$1" = 0 ]; then echo "  OK   $2"; else echo "  NO   $2"; BAD=1; fi; }
    variable() { gh api "repos/$REPO/environments/$1/variables/$2" --jq .value 2>/dev/null; }
    setting() { az webapp config appsettings list -n "$API" -g "$GROUP" --query "[?name=='$1'].value | [0]" -o tsv --only-show-errors; }
    printf '\nExercise addresses in %s (*.%s):\n' "$ENVIRONMENT" "$DOMAIN"
    delegated; verdict $? "certificate questions go to Azure (NS _acme-challenge)"
    proven; verdict $? 'the domain is proven to be yours (TXT asuid)'
    pointed; verdict $? "every name leads to the site app (CNAME *)"
    # Reading the vault needs a right that setting this up does not. Without it this is unknown, not missing: the check
    # that opens the site, below, still proves a valid certificate is in use.
    if stored=$(az keyvault certificate list --vault-name "$VAULT" --query "[?name=='exercise-sites'].id" -o tsv 2>&1); then
      [ -n "$stored" ]; verdict $? 'a certificate is stored'
    elif grep -qi 'forbidden' <<<"$stored"; then
      echo '  --   a certificate is stored: cannot tell, your account may not list certificates in the vault (harmless if the site opens below)'
    else
      verdict 1 "a certificate is stored (Azure did not answer: $(head -1 <<<"$stored"))"
    fi
    gh api "repos/$REPO/actions/variables/EXERCISE_SITE_ENVIRONMENTS" --jq .value 2>/dev/null | jq -e --arg e "$SHORT" 'index($e)' >/dev/null 2>&1; verdict $? 'the daily renewal job is on'
    [ "$(gh api "repos/$REPO/actions/workflows/exercise-site-certificate.yml" --jq .state 2>/dev/null)" = active ]; verdict $? 'GitHub has not paused that job'
    [ "$(variable "$ENVIRONMENT" EXERCISE_SITES)" = on ]; verdict $? 'Deploy Frontend publishes the site there too'
    [ "$(variable "$ENVIRONMENT" VITE_SEND_SITE_ADDRESS)" = true ]; verdict $? 'the site tells the API which address it was opened at'
    curl -sf -m 30 "https://$SITE/" | grep -qi '<!doctype html'; verdict $? "https://$SITE opens the site with a valid certificate"
    allowed=$(curl -s -m 30 -o /dev/null -w '%{http_code}' -H "X-Pulse-Site: $SITE" "https://$API.azurewebsites.net/api/exercise-context")
    [ "$allowed" = 404 ]; verdict $? 'the API finds no exercise at an address nobody has'
    [ "$(setting Cors__AppOwned)" = true ]; verdict $? 'the API lets each exercise address call it'
    [ "$(setting ExerciseAddresses__BaseDomain)" = "$DOMAIN" ]; verdict $? "new exercises get an address (stage 'live')"
    [ "$BAD" = 0 ] || stop "See the lines with NO. Before stage 'live' some of them are expected; the runbook says which."
    printf '\nEverything is in place.\n' ;;

  prepare)
    # Once the site sends its address, an address stored on no exercise finds none, and that would be the shared site itself.
    context() { curl -s -m 90 "$@" "https://$API.azurewebsites.net/api/exercise-context"; }
    if [ "$(context -o /dev/null -w '%{http_code}' -H "X-Pulse-Site: $DOMAIN")" != 200 ]; then
      shared=$(context | jq -r '.exerciseId // empty')
      [[ "$shared" =~ ^[0-9a-f-]{36}$ ]] || stop "$API does not say which exercise https://$DOMAIN shows. Nothing was changed."
      printf '\nFirst, https://%s must be stored on the exercise it shows. In the Azure portal, open the database sqldb-pulse-%s, then\nQuery editor, sign in with your work account, and run this. It must say 1 row affected:\n\n' "$DOMAIN" "$SHORT"
      printf "  UPDATE Exercises SET BrandedDomain = '%s'\n  WHERE Id = '%s' AND BrandedDomain IS NULL\n    AND NOT EXISTS (SELECT 1 FROM Exercises WHERE Hostname = '%s' OR BrandedDomain = '%s');\n" "$DOMAIN" "$shared" "$DOMAIN" "$DOMAIN"
      stop 'Run this script again after that. Nothing was changed.'
    fi
    # App Service reads the vault as this Microsoft account. It is the same application everywhere, with its own id in each directory.
    reader=$(az ad sp show --id abfa0a7c-a6b6-4736-8310-5855508787cd --query id -o tsv 2>/dev/null)
    [ -n "$reader" ] || stop "Could not find the account 'Microsoft Azure App Service' in $TENANT."
    vault_id=$(az keyvault show -n "$VAULT" -g "$GROUP" --query id -o tsv) && [ -n "$vault_id" ] || stop "Could not read $VAULT."
    az role assignment create --assignee-object-id "$reader" --assignee-principal-type ServicePrincipal \
      --role 'Key Vault Certificate User' --scope "$vault_id" -o none --only-show-errors || stop 'App Service was not allowed to read the certificate.'
    echo "  App Service may read the certificate in $VAULT"

    # Only main can use this environment, and nobody has to approve it: a renewal must not wait for a person.
    client=$(az identity show -n "$IDENTITY" -g "$GROUP" --query clientId -o tsv) && [ -n "$client" ] || stop "Could not read $IDENTITY."
    printf '{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' \
      | gh api -X PUT "repos/$REPO/environments/$RENEWAL" --input - >/dev/null || stop "Could not create the GitHub environment $RENEWAL."
    policies="repos/$REPO/environments/$RENEWAL/deployment-branch-policies"
    allowed() { gh api "$policies?per_page=100" --jq '[.branch_policies[] | "\(.type // "branch") \(.name)"] | join(", ")'; }
    [ -n "$(allowed)" ] || gh api -X POST "$policies" -f name=main >/dev/null || stop "Could not limit $RENEWAL to the main branch."
    [ "$(allowed)" = 'branch main' ] \
      || stop "The GitHub environment $RENEWAL allows '$(allowed)'. It must allow the branch main and nothing else. Remove the others, then run this again."
    put() { printf '%s' "$2" | gh secret set "$1" --repo "$REPO" --env "$RENEWAL" >/dev/null || stop "Could not set $1."; }
    put AZURE_CLIENT_ID "$client"
    put AZURE_TENANT_ID "$(az account show --query tenantId -o tsv)"
    put AZURE_SUBSCRIPTION_ID "$SUB"
    echo "  GitHub environment $RENEWAL: ready for the renewal job"
    gh variable set EXERCISE_SITES --body on --repo "$REPO" --env "$ENVIRONMENT" >/dev/null || stop 'Could not tell Deploy Frontend about the new site app.'
    gh variable set VITE_SEND_SITE_ADDRESS --body true --repo "$REPO" --env "$ENVIRONMENT" >/dev/null || stop 'Could not let the site tell the API its address.'
    # Production's run waits for an approval, so it is left to the person.
    if [ "$ENVIRONMENT" = uat ] && gh workflow run deploy-frontend.yml --repo "$REPO" --ref main -f environment=uat >/dev/null; then
      echo '  Deploy Frontend is running. It now publishes the site there too'
    else
      echo '  Deploy Frontend will publish the site there too. Run it once now.'
    fi
    show_records
    printf '\nThen run this again with  certificate  at the end.\n' ;;

  certificate)
    delegated && proven && pointed || { show_records; stop 'Not all of these records are visible yet. New ones can take an hour. Nothing was changed.'; }
    now=$(gh api "repos/$REPO/actions/variables/EXERCISE_SITE_ENVIRONMENTS" --jq .value 2>/dev/null) && [ -n "$now" ] || now='[]'
    now=$(jq -c --arg e "$SHORT" '. + [$e] | unique' <<<"$now") || stop 'The repository variable EXERCISE_SITE_ENVIRONMENTS is not a list.'
    gh variable set EXERCISE_SITE_ENVIRONMENTS --body "$now" --repo "$REPO" >/dev/null || stop 'Could not turn on the renewal job.'
    gh workflow run exercise-site-certificate.yml --repo "$REPO" --ref main || stop 'Could not start the renewal job. Start it in GitHub > Actions > Exercise Site Certificate.'
    printf "\nThe job is getting the first certificate: https://github.com/%s/actions/workflows/exercise-site-certificate.yml\nWhen it is green, set exerciseSitesStage = 'serve' and run Deploy Infrastructure.\n" "$REPO" ;;

  finish)
    curl -sf -m 30 "https://$SITE/" | grep -qi '<!doctype html' || stop "https://$SITE does not open the site yet. Nothing was changed."
    gh variable set EXERCISE_SITES_SERVING --body true --repo "$REPO" --env "$RENEWAL" >/dev/null || stop 'Could not turn on the daily check.'
    printf '\nDone. https://%s opens the site, and the daily job now also checks its certificate.\n' "$SITE" ;;
esac
