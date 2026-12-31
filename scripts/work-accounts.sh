#!/usr/bin/env bash
# Lets staff sign in to Pulse and Cadence with their Microsoft work account (docs/OPERATE.md, "Signing in with a work account").
# In Azure Cloud Shell (Bash), as someone who can change both web apps, is an admin of both GitHub repositories, and may
# register apps in the directory below:
#
#   bash work-accounts.sh uat on 'tenant-id=agency.gov,sub.agency.gov; other-tenant-id=city.org'
#   bash work-accounts.sh production <production subscription id> on '...'
#
#   on      registers the two apps the first time. Later it only replaces the list of who is trusted, which is always the whole list
#   renew   replaces the client secrets, which last a year, and then deletes the old ones at Microsoft
#   check   shows whether it is on, who is trusted and when the secrets end. Changes nothing
#   off     turns it off. The registrations stay, so that  on  can turn it on again
#
# The list says whose accounts are let in: a Microsoft tenant, and the email domains it may speak for. LIST A DOMAIN ONLY AFTER
# CONFIRMING THAT THE CUSTOMER OWNS IT: that tenant can then sign in as any staff member with an address there.
# The registrations live in the directory dynamiscobra.com. For another one, put  DIRECTORY=example.com  in front of the command.
# EXCEPT WITH check, IT RESTARTS BOTH APIs: never during an exercise. The secrets are never shown.
set -uo pipefail
umask 077

DIRECTORY="${DIRECTORY:-dynamiscobra.com}"
UAT_SUBSCRIPTION='2a127d53-c9bf-471a-8196-3155eae6cb1b' # Shared SandBox
GUID='[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}'
stop() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
usage="Run it as: bash work-accounts.sh uat on 'tenant-id=agency.gov'   (or renew, check, off). For production, its subscription id comes after the word production."

ENVIRONMENT="${1:-}"; shift || true
case "$ENVIRONMENT" in
  uat) SUB=$UAT_SUBSCRIPTION SHORT=uat TENANT=dynamiscobra.com PULSE_APP=app-pulse-api-uat-dynamis CADENCE_APP=app-cadence-api-uat LABEL=' (UAT)' ;;
  production)
    SUB="${1:-}"; shift || true
    [[ "$SUB" =~ ^$GUID$ ]] || stop "$usage"
    [ "${SUB,,}" != "$UAT_SUBSCRIPTION" ] || stop 'That is Shared SandBox, the UAT subscription.'
    SHORT=prod TENANT=dynamis.com PULSE_APP=app-pulse-api-prod-dynamis CADENCE_APP=app-cadence-api-prod LABEL='' ;;
  *) stop "$usage" ;;
esac
MODE="${1:-}" TRUSTED="${2:-}"
case "$MODE" in
  on)
    domains='[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+'
    entry="$GUID *= *$domains( *, *$domains)*"
    [[ "$TRUSTED" =~ ^\ *$entry(\ *\;\ *$entry)*\ *\;?\ *$ ]] || stop "The list must look like 'tenant-id=agency.gov,sub.agency.gov; other-tenant-id=city.org'." ;;
  renew | check | off) ;;
  *) stop "$usage" ;;
esac
APPS=(Pulse Cadence)
declare -A APP=([Pulse]=$PULSE_APP [Cadence]=$CADENCE_APP)
declare -A RG=([Pulse]="rg-pulse-$SHORT-centralus" [Cadence]="rg-cadence-$SHORT-centralus")
declare -A REPO=([Pulse]=dynamisinc/pulse [Cadence]=dynamisinc/cadence)
declare -A METHODS=([Pulse]="https://$PULSE_APP.azurewebsites.net/api/auth/sso/methods" [Cadence]="https://$CADENCE_APP.azurewebsites.net/api/auth/methods")

# --- Check everything before changing anything --------------------------------------
for tool in az gh jq curl; do command -v "$tool" >/dev/null || stop "$tool is not installed. Use Azure Cloud Shell."; done
if ! az account set --subscription "$SUB" 2>/dev/null; then
  echo "This Azure sign-in cannot see the $ENVIRONMENT subscription. Sign in to the $TENANT directory:"
  az login --tenant "$TENANT" --use-device-code -o none && az account set --subscription "$SUB" || stop "Could not sign in to $TENANT."
fi
gh auth status --hostname github.com >/dev/null 2>&1 || gh auth login --hostname github.com --git-protocol https --web || stop 'Not signed in to GitHub.'

WORK=$(mktemp -d) || stop 'Could not make a temporary folder.'
trap 'rm -rf "$WORK"' EXIT
for app in "${APPS[@]}"; do
  [ "$(gh api "repos/${REPO[$app]}" --jq .permissions.admin)" = true ] || stop "This GitHub account is not an admin of ${REPO[$app]}."
  # Settings go through files, so that no secret is ever on a command line or in the output.
  az webapp config appsettings list -n "${APP[$app]}" -g "${RG[$app]}" -o json --only-show-errors > "$WORK/$app.now" || stop "Could not read the settings of ${APP[$app]}."
  curl -sf -m 60 "${METHODS[$app]}" > "$WORK/$app.methods" && jq -e 'type == "array"' "$WORK/$app.methods" >/dev/null \
    || stop "$app in $ENVIRONMENT does not answer, or is too old to know work accounts. Deploy it first."
done
setting() { # app name
  jq -r --arg name "Sso__$2" '.[] | select(.name == $name) | .value // ""' "$WORK/$1.now"
}
offered() { # app
  curl -s -m 15 "${METHODS[$1]}" | jq -e 'any(.[]?; (.key // .provider) == "microsoft")' >/dev/null 2>&1
}

# --- Microsoft Graph, in the directory that holds the registrations ------------------
graph_sign_in() {
  local token
  graph_token() { az account get-access-token --tenant "$DIRECTORY" --resource-type ms-graph --query accessToken -o tsv 2>/dev/null; }
  if ! token=$(graph_token) || [ -z "$token" ]; then
    echo "Sign in to the $DIRECTORY directory, which holds the registrations:"
    az login --tenant "$DIRECTORY" --use-device-code --allow-no-subscriptions -o none || stop "Could not sign in to $DIRECTORY."
    token=$(graph_token) && [ -n "$token" ] || stop "Could not sign in to $DIRECTORY."
    az account set --subscription "$SUB" || stop "Could not go back to the $ENVIRONMENT subscription."
  fi
  printf 'Authorization: Bearer %s\n' "$token" > "$WORK/graph"
}
graph() { # method path [body-file] [content-type]   answers in $WORK/answer
  local status
  status=$(curl -s -m 60 -o "$WORK/answer" -w '%{http_code}' -X "$1" -H "@$WORK/graph" -H "Content-Type: ${4:-application/json}" \
    ${3:+--data-binary "@$3"} "https://graph.microsoft.com/v1.0/$2")
  [[ "$status" == 2* ]]
}
graph_error() { jq -r '.error.message // "no answer"' "$WORK/answer" 2>/dev/null; }

if [ "$MODE" = check ]; then
  BAD=0
  verdict() { # result description
    if [ "$1" = 0 ]; then echo "  OK   $2"; else echo "  NO   $2"; BAD=1; fi
  }
  graph_sign_in
  for app in "${APPS[@]}"; do
    printf '\n%s in %s:\n' "$app" "$ENVIRONMENT"
    id=$(setting "$app" Providers__microsoft__ClientId)
    jq -e 'any(.[]; (.key // .provider) == "microsoft")' "$WORK/$app.methods" >/dev/null; verdict $? 'the sign-in page offers Microsoft'
    [ -n "$id" ] && graph GET "applications(appId='$id')?\$select=displayName,signInAudience,web,passwordCredentials"; verdict $? "the registration exists in $DIRECTORY"
    jq -e --arg url "$(setting "$app" CallbackUrl)" '$url != "" and any(.web.redirectUris[]?; . == $url)' "$WORK/answer" >/dev/null 2>&1; verdict $? 'it has the callback address of this API'
    ends=$(jq -r '[.passwordCredentials[]?.endDateTime] | max // "never made"' "$WORK/answer" 2>/dev/null)
    [[ "$ends" > "$(date -u -d '+30 days' +%FT%TZ)" ]] && [ "$ends" != 'never made' ]; verdict $? "its newest secret lasts at least 30 more days (${ends%T*})"
    names=$(gh api "repos/${REPO[$app]}/environments/$ENVIRONMENT/secrets?per_page=100" --jq '.secrets[].name')
    [ "$(grep -cxE 'SSO_MICROSOFT_(CLIENT_ID|CLIENT_SECRET|TRUSTED)' <<<"$names")" = 3 ]; verdict $? 'GitHub keeps it on at the next Deploy Infrastructure'
    echo "       trusted: $(setting "$app" Providers__microsoft__Trusted)"
  done
  [ "$BAD" = 0 ] || stop 'Something is not right: see the lines with NO.'
  printf '\nEverything is in place.\n'
  exit 0
fi

case "$MODE" in
  on) printf '\nThese accounts will be let in, and no others:\n  %s\nUntil now:\n  %s\n' "$TRUSTED" "$(setting Pulse Providers__microsoft__Trusted)" ;;
  renew)
    for app in "${APPS[@]}"; do [ "$(setting "$app" Enabled)" = true ] || stop "It is off in $app, and renewing would turn it on. Use  on  for that."; done
    printf '\nThis replaces the client secrets of both apps.\n' ;;
  off) printf '\nThis turns work accounts OFF in both apps. Staff sign in with their password again.\n' ;;
esac
printf 'It restarts both APIs in %s. Nobody should be running an exercise there.\n' "${ENVIRONMENT^^}"
read -r -p 'Type yes to continue: ' answer
[ "$answer" = yes ] || stop 'Nothing was changed.'

apply() { # app   reads $WORK/<app>.new
  az webapp config appsettings set -n "${APP[$1]}" -g "${RG[$1]}" --settings "@$WORK/$1.new" -o none --only-show-errors || return 1
  az webapp restart -n "${APP[$1]}" -g "${RG[$1]}" -o none --only-show-errors || return 1
  echo "  ${APP[$1]}: set"
}
# After a restart the old process can keep answering for a while, so one good answer is not enough.
wait_until() { # app offered|gone
  local good=0
  printf '  %s: restarting' "$1"
  for _ in $(seq 60); do
    if [ "$2" = offered ]; then offered "$1"; else curl -sf -m 15 "${METHODS[$1]}" >/dev/null && ! offered "$1"; fi && good=$((good + 1)) || good=0
    if [ "$good" = 6 ]; then echo ', ready'; return; fi
    printf '.'; sleep "${POLL_SECONDS:-10}"
  done
  echo; stop "$1 did not come back as it should within 10 minutes. If the button is missing, the log of ${APP[$1]} says which setting is wrong."
}

if [ "$MODE" = off ]; then
  LEFT=0
  for app in "${APPS[@]}"; do
    # The id and the secret stay in the web app, so that  on  finds them. The switch is what counts.
    echo '{"Sso__Enabled":"false"}' > "$WORK/$app.new"
    apply "$app" || stop "Could not change $app. Work accounts are STILL ON there."
    gh secret delete SSO_MICROSOFT_CLIENT_ID --repo "${REPO[$app]}" --env "$ENVIRONMENT" >/dev/null 2>&1
    names=$(gh api "repos/${REPO[$app]}/environments/$ENVIRONMENT/secrets?per_page=100" --jq '.secrets[].name') || LEFT=1
    ! grep -qx SSO_MICROSOFT_CLIENT_ID <<<"$names" || LEFT=1
  done
  for app in "${APPS[@]}"; do wait_until "$app" gone; done
  [ "$LEFT" = 0 ] || stop 'It is off now, but GitHub would turn it on again at the next Deploy Infrastructure. Run this again.'
  printf '\nDone. Work accounts are off. Sessions that are already open last until they end, 12 hours at most.\n'
  exit 0
fi

graph_sign_in
for app in "${APPS[@]}"; do
  name="$app$LABEL"
  callback="https://${APP[$app]}.azurewebsites.net/api/auth/sso/callback"
  id=$(setting "$app" Providers__microsoft__ClientId)
  setting "$app" Providers__microsoft__ClientSecret | tr -d '\n' > "$WORK/$app.secret"
  if [ -n "$id" ]; then
    graph GET "applications(appId='$id')" || stop "$app uses the registration $id, which is not in $DIRECTORY: $(graph_error)"
  else
    # One from an earlier run that did not finish is used again.
    graph GET "applications?\$filter=$(jq -rn --arg name "$name" '"displayName eq \u0027\($name)\u0027" | @uri')" || stop "Could not look for registrations in $DIRECTORY: $(graph_error)"
    jq --arg url "$callback" 'first(.value[] | select(any(.web.redirectUris[]; . == $url)))' "$WORK/answer" > "$WORK/found" 2>/dev/null
    if [ -s "$WORK/found" ]; then
      mv "$WORK/found" "$WORK/answer"
    else
      # Sign-in only: openid, profile and email of Microsoft Graph. Nothing in the customer's directory can be read.
      jq -n --arg name "$name" --arg url "$callback" '{
        displayName: $name, signInAudience: "AzureADMultipleOrgs", web: {redirectUris: [$url]},
        optionalClaims: {idToken: [{name: "email"}, {name: "acct"}]},
        requiredResourceAccess: [{resourceAppId: "00000003-0000-0000-c000-000000000000", resourceAccess: [
          {id: "37f7f235-527c-4136-accd-4a02d197296e", type: "Scope"},
          {id: "14dad69e-099b-42c9-810b-d002981feec1", type: "Scope"},
          {id: "64a6cdd6-aab1-4aaf-94b8-3cc8405e90d0", type: "Scope"}]}]}' > "$WORK/body"
      graph POST applications "$WORK/body" || stop "Could not register $name in $DIRECTORY: $(graph_error)
Registering apps may be closed there. Ask an administrator of $DIRECTORY for the Application Developer role, or use another
directory with DIRECTORY=... in front of the command. Any directory will do: customers sign in from their own."
      echo "  $name: registered in $DIRECTORY"
    fi
    id=$(jq -r .appId "$WORK/answer")
  fi
  object=$(jq -r .id "$WORK/answer")
  printf '%s' "$id" > "$WORK/$app.id"
  # The answer holds the secrets so far.
  jq -r --arg object "$object" '.passwordCredentials[]? | "\($object) \(.keyId)"' "$WORK/answer" > "$WORK/$app.old"
  # Whether the tenant owns the domain of the address. Without it, sign-in goes by the sign-in name, which is as safe.
  jq -n '{optionalClaims: {idToken: [{name: "email"}, {name: "acct"}, {name: "xms_edov"}]}}' > "$WORK/body"
  graph PATCH "applications/$object" "$WORK/body" || echo "  $name: Microsoft did not accept the optional claim xms_edov. People sign in by their sign-in name instead."

  # The product's own icon, for Microsoft's approval screen. Sign-in works without it.
  if ! { gh api "repos/dynamisinc/pulse/contents/scripts/icons/${app,,}.png" -H 'Accept: application/vnd.github.raw' > "$WORK/icon" 2>/dev/null \
    && graph PUT "applications/$object/logo" "$WORK/icon" image/png; }; then
    echo "  $name: the icon could not be set. Add it at entra.microsoft.com, App registrations, $name, Branding."
  fi

  if [ "$MODE" = renew ] || [ ! -s "$WORK/$app.secret" ]; then
    jq -n --arg end "$(date -u -d '+1 year' +%FT%TZ)" --arg name "$ENVIRONMENT $(date -u +%F)" \
      '{passwordCredential: {displayName: $name, endDateTime: $end}}' > "$WORK/body"
    graph POST "applications/$object/addPassword" "$WORK/body" || stop "Could not make a client secret for $name: $(graph_error)"
    jq -rj .secretText "$WORK/answer" > "$WORK/$app.secret"
    rm -f "$WORK/answer"
    touch "$WORK/$app.renewed"
    echo "  $name: new client secret, good for a year"
  fi
  [ -s "$WORK/$app.secret" ] || stop "There is no client secret for $name."
  if [ "$MODE" = on ]; then printf '%s' "$TRUSTED"; else setting "$app" Providers__microsoft__Trusted | tr -d '\n'; fi > "$WORK/$app.trusted"
  jq -n --arg url "$callback" --rawfile id "$WORK/$app.id" --rawfile secret "$WORK/$app.secret" --rawfile trusted "$WORK/$app.trusted" '{
    Sso__Enabled: "true", Sso__CallbackUrl: $url, Sso__Providers__microsoft__ClientId: $id,
    Sso__Providers__microsoft__ClientSecret: $secret, Sso__Providers__microsoft__Trusted: $trusted}' > "$WORK/$app.new" || stop 'Could not prepare the settings.'
done

again='Run this again.'
for app in "${APPS[@]}"; do
  # The id last: it is what turns the feature on at the next Deploy Infrastructure.
  for pair in CLIENT_SECRET:secret TRUSTED:trusted CLIENT_ID:id; do
    gh secret set "SSO_MICROSOFT_${pair%:*}" --repo "${REPO[$app]}" --env "$ENVIRONMENT" < "$WORK/$app.${pair#*:}" >/dev/null || stop "Could not save the settings in ${REPO[$app]}. $again"
  done
done
echo '  GitHub: settings saved'
for app in "${APPS[@]}"; do apply "$app" || stop "Could not change $app. $again"; done
for app in "${APPS[@]}"; do wait_until "$app" offered; done

# Only now that both apps use the new one. Until it is deleted, an old secret keeps working at Microsoft.
for app in "${APPS[@]}"; do
  [ -e "$WORK/$app.renewed" ] && [ -s "$WORK/$app.old" ] || continue
  while read -r object key; do
    jq -n --arg key "$key" '{keyId: $key}' > "$WORK/body"
    graph POST "applications/$object/removePassword" "$WORK/body" || stop "Both apps use new secrets, but an old one of $app$LABEL still works: $(graph_error)
Delete it at entra.microsoft.com, App registrations, $app$LABEL, Certificates and secrets."
  done < "$WORK/$app.old"
  echo "  $app$LABEL: old client secrets deleted"
done

printf '\nDone. Staff can sign in to Pulse and Cadence with their work account in %s.\n' "$ENVIRONMENT"
if [ "$MODE" = on ]; then
  echo 'Most organizations want their IT to approve each app once. Send an administrator there (Cloud Application Administrator or'
  echo 'higher) these links. They need no account in Pulse or Cadence:'
  tr ';' '\n' <<< "$TRUSTED" | tr -d ' ' | while IFS='=' read -r tenant domains; do
    [ -n "$tenant" ] || continue
    echo "  $domains"
    for app in "${APPS[@]}"; do
      echo "    $app$LABEL: https://login.microsoftonline.com/$tenant/adminconsent?client_id=$(cat "$WORK/$app.id")"
    done
  done
fi
