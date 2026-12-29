#!/usr/bin/env bash
# Emails you when production's monthly cost gets close to your budget. In Azure Cloud Shell (Bash):
#
#   bash spending-alert.sh <production subscription id> <dollars a month>
#
# It counts only production's resource groups. It never stops anything. Run it again to change the amount.
set -uo pipefail

SUB="${1:-}" AMOUNT="${2:-}"
stop() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
[[ "$SUB" =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || stop 'Give the production subscription id and the amount: bash spending-alert.sh <id> 500'
[[ "$AMOUNT" =~ ^[1-9][0-9]*$ ]] || stop 'Give the monthly amount in whole dollars: bash spending-alert.sh <id> 500'
az account set --subscription "$SUB" || stop 'This Azure sign-in cannot see that subscription.'
EMAIL=$(az ad signed-in-user show --query 'mail || userPrincipalName' -o tsv)
[ -n "$EMAIL" ] || stop 'Could not read your email address from Azure.'

URL="https://management.azure.com/subscriptions/$SUB/providers/Microsoft.Consumption/budgets/production?api-version=2023-05-01"
# A budget that exists keeps its start date: Azure refuses to change it.
START=$(az rest --method get --url "$URL" --query properties.timePeriod.startDate -o tsv 2>/dev/null)
BODY=$(jq -n --argjson amount "$AMOUNT" --arg email "$EMAIL" --arg start "${START:-$(date -u +%Y-%m-01T00:00:00Z)}" '
  def alert($type; $percent): {enabled: true, operator: "GreaterThanOrEqualTo", threshold: $percent, thresholdType: $type, contactEmails: [$email]};
  {properties: {category: "Cost", amount: $amount, timeGrain: "Monthly", timePeriod: {startDate: $start},
    filter: {dimensions: {name: "ResourceGroupName", operator: "In",
      values: ["rg-pulse-prod-centralus", "rg-cadence-prod-centralus", "rg-deploy-prod-centralus"]}},
    notifications: {actual80: alert("Actual"; 80), actual100: alert("Actual"; 100), forecast100: alert("Forecasted"; 100)}}}')
az rest --method put --url "$URL" --body "$BODY" -o none || stop 'Azure did not accept the budget. A new subscription can take up to 48 hours before budgets work.'
echo "Done. $EMAIL gets an email at 80% and 100% of \$$AMOUNT a month, and when Azure expects the month to end above it."
