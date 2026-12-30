#!/usr/bin/env bash
# Creates production's exercises and gives the staff accounts their roles (docs/PRODUCTION-LAUNCH.md, step 5, parts 1 to 3).
# In Azure Cloud Shell (Bash):
#
#   bash create-exercises.sh <production subscription id> [time zone, such as America/Chicago]
#
# The time zone is America/New_York unless you name another. It is set only while an exercise is in build and still has the
# default, UTC, because no staff page can change it.
# It is safe to run again: whatever exists is left as it is. It prints no password.
set -uo pipefail

SUB="${1:-}" ZONE="${2:-America/New_York}" WEB=app-pulse-api-prod-dynamis RG=rg-pulse-prod-centralus REPO=dynamisinc/pulse
SETUP_HOST="$WEB.azurewebsites.net"
API="${PULSE_API:-https://$SETUP_HOST}"
stop() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
[[ "$SUB" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || stop 'Give the production subscription id: bash create-exercises.sh <id>'
az account set --subscription "$SUB" || stop 'This Azure sign-in cannot see that subscription.'

SETTINGS=$(az webapp config appsettings list -n "$WEB" -g "$RG" -o json) || stop "Could not read the settings of $WEB."
setting() { jq -r --arg n "$1" '.[] | select(.name == $n) | .value' <<<"$SETTINGS"; }
SECRET=$(setting Authentication__Bootstrap__Secret)
[ -n "$SECRET" ] || stop 'The setup routes are turned off (no bootstrap secret), so there is nothing to do.'
ADMIN_KEY=$(jq -r '.[] | select(.value == "orgadmin1" and (.name | endswith("__Username"))) | .name | sub("__Username$"; "__Secret")' <<<"$SETTINGS")
ADMIN_SECRET=$(setting "$ADMIN_KEY")
[ -n "$ADMIN_SECRET" ] || stop 'orgadmin1 is not in the staff accounts.'

# Secrets go to curl in files that only this process can read, never on its command line.
TMP=$(mktemp -d) || stop 'Could not make a temporary folder.'
trap 'rm -rf "$TMP"' EXIT
chmod 700 "$TMP"
printf 'X-Bootstrap-Secret: %s\n' "$SECRET" >"$TMP/setup"
: >"$TMP/none"
CODE='' REPLY_BODY=''
call() { # method path header-file [json on stdin]
  cat >"$TMP/sent"
  for _ in 1 2 3 4 5; do
    CODE=$(curl -sS -m 60 -o "$TMP/reply" -w '%{http_code}' -X "$1" "$API$2" -H @"$TMP/$3" \
      -H 'Content-Type: application/json' --data-binary @"$TMP/sent") || CODE=000
    [ "$CODE" = 429 ] || break
    echo '  (the server allows a few of these calls a minute: waiting 30 seconds)'
    sleep 30
  done
  REPLY_BODY=$(cat "$TMP/reply" 2>/dev/null)
}
field() { jq -r "$1" <<<"$REPLY_BODY" 2>/dev/null; }

assign() { # host user role [name]: only a call with a name can create an exercise, and what it creates is live at once
  jq -n --arg h "$1" --arg u "$2" --arg r "$3" --arg n "${4:-}" \
    '{hostname: $h, staff: {username: $u, role: $r}} + (if $n == "" then {} else {exerciseName: $n} end)' >"$TMP/body"
  call POST /api/ops/bootstrap-exercise setup <"$TMP/body"
  [ "$CODE" = 200 ] || stop "Could not make $2 a $3 at $1 ($CODE): ${REPLY_BODY:0:300}"
  echo "  $2: $3"
}

echo '== Setup exercise (staff accounts only)'
assign "$SETUP_HOST" orgadmin1 orgAdmin Setup
SETUP_ID=$(field .exerciseId)
assign "$SETUP_HOST" controller1 controller
assign "$SETUP_HOST" planner1 planner

sign_in() { # exercise-id header-file
  jq -n --arg s "$ADMIN_SECRET" --arg e "$1" '{username: "orgadmin1", secret: $s, exerciseId: $e}' >"$TMP/body"
  call POST /api/auth/staff/login none <"$TMP/body"
  [ "$CODE" = 200 ] || stop "orgadmin1 could not sign in ($CODE)."
  printf 'Authorization: Bearer %s\n' "$(field .token)" >"$TMP/$2"
}
time_zone() { # exercise-id
  local now
  sign_in "$1" planner
  call GET /api/staff/exercise-settings planner </dev/null
  now=$(field .timeZone)
  [ "$CODE" = 200 ] && [ -n "$now" ] || stop "Could not read the exercise settings ($CODE)."
  if [ "$now" = UTC ] && [ "$ZONE" != UTC ]; then
    # The server replaces every setting, so send back all that it returned. It takes the channels under another name.
    jq --arg z "$ZONE" '.timeZone = $z | .enabledChannels = [.channels[] | select(.enabled) | .id]' <<<"$REPLY_BODY" >"$TMP/body"
    call PUT /api/staff/exercise-settings planner <"$TMP/body"
    [ "$CODE" = 200 ] || stop "Could not set the time zone to $ZONE ($CODE): ${REPLY_BODY:0:300}"
    now=$(field .timeZone)
  fi
  echo "  time zone: $now"
}

sign_in "$SETUP_ID" staff
call POST /api/staff/org-scope staff </dev/null
[ "$CODE" = 204 ] || stop "orgadmin1 could not open the organization ($CODE)."

exercise() { # host name
  local id status
  printf '\n== %s\n' "$1"
  call GET /api/org/exercises staff </dev/null
  [ "$CODE" = 200 ] || stop "Could not list the exercises ($CODE)."
  id=$(field "map(select(.hostname == \"$1\"))[0].exerciseId // empty")
  if [ -z "$id" ]; then
    jq -n --arg h "$1" --arg n "$2" '{name: $n, hostname: $h}' >"$TMP/body"
    call POST /api/org/exercises staff <"$TMP/body"
    [ "$CODE" = 201 ] || stop "Could not create it ($CODE): ${REPLY_BODY:0:300}"
    id=$(field .exercise.exerciseId) status=$(field .exercise.status)
    echo "  created, status: $status"
  else
    status=$(field "map(select(.hostname == \"$1\"))[0].status")
    echo "  already there, status: $status"
  fi
  assign "$1" controller1 controller
  [ "$(field .exerciseId)" = "$id" ] || stop 'The roles went to a different exercise. Do not continue.'
  assign "$1" planner1 planner
  [ "$status" != build ] || time_zone "$id"
  echo "  id: $id"
}
exercise pulse.cobrasoftware.com 'Demonstration'
exercise rehearsal.pulse.cobrasoftware.com 'Rehearsal 1'
exercise rehearsal2.pulse.cobrasoftware.com 'Rehearsal 2'

printf '\n== Site addresses\n'
gh variable set VITE_SEND_SITE_ADDRESS --env production --body true --repo "$REPO" ||
  stop 'Could not set VITE_SEND_SITE_ADDRESS in GitHub. Run "gh auth login", then run this again.'
echo '  Each site will open its own exercise after the next Deploy Frontend with "production".'
printf '\nDone.\n'
