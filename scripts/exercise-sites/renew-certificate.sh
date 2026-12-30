#!/usr/bin/env bash
# Keeps the certificate for *.<domain> valid (#679). Run by .github/workflows/exercise-site-certificate.yml, signed in to Azure:
#
#   bash renew-certificate.sh uat|prod [force]
#
# When the certificate in the key vault is missing or has under 30 days left, it gets a new one from Let's Encrypt and stores it
# there. App Service takes it from the vault within 24 hours. It then checks what visitors are really given, and fails when that
# has under 14 days left, so that a break anywhere in the chain is noticed two weeks early.
set -euo pipefail
umask 077

NAME=exercise-sites
RENEW_BELOW_DAYS=30
ALARM_BELOW_DAYS=14
stop() { echo "::error::$*" >&2; exit 1; }

case "${1:-}" in
  uat) DOMAIN=pulse-uat.cobrasoftware.com ;;
  prod) DOMAIN=pulse.cobrasoftware.com ;;
  *) stop 'Run it as: bash renew-certificate.sh uat|prod [force]' ;;
esac
GROUP="rg-pulse-$1-centralus" VAULT="kv-pulse-$1-dynamis" ZONE="_acme-challenge.$DOMAIN"

days_until() { # date
  local end
  end=$(date -d "$1" +%s) || stop "Could not read the date '$1'."
  echo $(((end - $(date +%s)) / 86400))
}
clear_answer() { az network dns record-set txt delete -g "$GROUP" -z "$ZONE" -n @ --yes -o none --only-show-errors; }

# certbot calls this script back to put its answer in DNS, and to take it away again.
case "${2:-}" in
  answer)
    clear_answer
    # --value= because an answer can start with a dash.
    az network dns record-set txt add-record -g "$GROUP" -z "$ZONE" -n @ --value="$CERTBOT_VALIDATION" -o none --only-show-errors
    # Let's Encrypt asks the zone's own servers, so wait until each of them has it.
    servers=$(az network dns zone show -g "$GROUP" -n "$ZONE" --query 'nameServers' -o tsv)
    [ -n "$servers" ] || stop "The DNS zone $ZONE has no servers."
    for server in $servers; do
      for try in $(seq 30); do
        dig +short +time=5 +tries=1 TXT "$ZONE" "@$server" ${DNS_PORT:+-p "$DNS_PORT"} | grep -qF "\"$CERTBOT_VALIDATION\"" && continue 2
        [ "$try" = 30 ] || sleep "${POLL_SECONDS:-5}"
      done
      stop "$server did not show the DNS answer in time."
    done
    exit 0 ;;
  clear) clear_answer; exit 0 ;;
  '' | force) ;;
  *) stop "Unknown option '$2'." ;;
esac

expires=$(az keyvault certificate list --vault-name "$VAULT" --query "[?name=='$NAME'].attributes.expires | [0]" -o tsv) \
  || stop "Could not read the key vault $VAULT."
[ -z "$expires" ] || echo "The stored certificate for *.$DOMAIN has $(days_until "$expires") days left."

if [ "${2:-}" = force ] || [ -z "$expires" ] || [ "$(days_until "$expires")" -lt "$RENEW_BELOW_DAYS" ]; then
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  self="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
  certbot certonly --non-interactive --agree-tos --register-unsafely-without-email --manual --preferred-challenges dns \
    --manual-auth-hook "bash '$self' $1 answer" --manual-cleanup-hook "bash '$self' $1 clear" \
    --key-type rsa --rsa-key-size 2048 --cert-name "$NAME" -d "*.$DOMAIN" ${ACME_SERVER:+--server "$ACME_SERVER"} \
    --config-dir "$work/config" --work-dir "$work/work" --logs-dir "$work/logs" \
    || stop "Let's Encrypt gave no certificate for *.$DOMAIN. Check the _acme-challenge records at the domain's registrar."
  # The file lives for seconds in a private folder. The old cipher is the one every Azure service is known to read.
  openssl pkcs12 -export -keypbe PBE-SHA1-3DES -certpbe PBE-SHA1-3DES -macalg sha1 -passout pass: \
    -in "$work/config/live/$NAME/fullchain.pem" -inkey "$work/config/live/$NAME/privkey.pem" -out "$work/certificate.pfx"
  az keyvault certificate import --vault-name "$VAULT" -n "$NAME" -f "$work/certificate.pfx" -o none --only-show-errors \
    || stop "The new certificate could not be stored in $VAULT."
  echo "A new certificate for *.$DOMAIN is stored. It is valid until $(openssl x509 -enddate -noout -in "$work/config/live/$NAME/cert.pem" | cut -d= -f2)."
fi

# Any name does: they all share the certificate. No exercise can take this one (ExerciseBaseDomain.ReservedLabels).
site="certificate-check.$DOMAIN"
if ! getent hosts "$site" >/dev/null; then
  [ "${SERVING:-}" != true ] || stop "*.$DOMAIN has no DNS record any more, so no exercise address opens."
  echo "::warning::*.$DOMAIN has no DNS record, so there is no live certificate to check. This is expected until the addresses are switched on."
  exit 0
fi
end=$(openssl s_client -connect "$site:${HTTPS_PORT:-443}" -servername "$site" -verify_hostname "$site" -verify_return_error </dev/null 2>/dev/null \
  | openssl x509 -enddate -noout 2>/dev/null | cut -d= -f2) || end= # a certificate that fails verification can still be printed
if [ -z "$end" ]; then
  # The DNS records come before the stage 'serve', so a first certificate can exist before anyone is given it.
  [ "${SERVING:-}" = true ] || { echo "::warning::$site does not answer with the certificate yet. This is expected before the stage 'serve'."; exit 0; }
  stop "Visitors to $site do not get a valid certificate."
fi
left=$(days_until "$end")
echo "Visitors to $site get a certificate with $left days left."
[ "$left" -ge "$ALARM_BELOW_DAYS" ] || stop "Visitors still get a certificate with only $left days left. App Service has not taken the renewed one."
