# Production launch: Pulse, and Cadence beside it

**Status:** Written 2026-12-25. **Not run yet.** Correct this file as you go.

Production starts the way UAT runs today: one server, one exercise, stored under the API's own host name. A second
exercise address comes later, with [its own runbook](features/exercise-isolation/SECOND-EXERCISE-ADDRESS-RUNBOOK.md).

| | Pulse | Cadence |
|---|---|---|
| Site | `pulse.cobrasoftware.com` | `cadence.cobrasoftware.com` |
| API | `app-pulse-api-prod-dynamis.azurewebsites.net` | `app-cadence-api-prod.azurewebsites.net` |
| Resource group | `rg-pulse-prod-centralus` | `rg-cadence-prod-centralus` |
| Static Web App | `stapp-pulse-prod` | `stapp-cadence-prod` |
| SQL server / database | `sql-pulse-prod-dynamis` / `sqldb-pulse-prod` | `sql-cadence-prod-dynamis` / `sqldb-cadence-prod` |

A merge to `main` never deploys production. Every production deployment is a manual workflow run.
In **Deploy Infrastructure** the choice is called `prod`; in the backend and frontend workflows it is `production`. Both use
the GitHub environment named `production`.

## 1. Prepare Azure and GitHub

1. **Raise the App Service quota.** Production goes in Shared SandBox, beside UAT, which the scripts already use by default. In
   Central US the P1v3 limit there is 1 ([load test report](demo/LOAD-TEST-REPORT.md)) and UAT uses it, so ask for 2. Check
   that the B1 limit leaves room for one more, for Cadence. UAT and production need separate service principals, each with
   roles on its own resource groups only.

   Check the AI quota too, because the first deployment creates the AI models and fails without it. It needs 50 for `gpt-5.4`
   and 100 for `gpt-5.4-mini` (thousands of tokens a minute, Data Zone Standard), on top of what UAT uses:
   ```powershell
   az cognitiveservices usage list -l centralus --query "[?contains(name.value, 'DataZoneStandard') && contains(name.value, '5.4')].{name:name.value, used:currentValue, limit:limit}" -o table
   ```
2. **Create both resource groups** and give the deployment service principal **Contributor** and **User Access Administrator**
   on the Pulse one, and **Contributor** on the Cadence one. Without the second role on Pulse the whole deployment fails.
   ```powershell
   az group create -n rg-pulse-prod-centralus -l centralus --tags Environment=prod Application=pulse ManagedBy=Bicep
   az group create -n rg-cadence-prod-centralus -l centralus --tags Environment=prod Application=cadence ManagedBy=Bicep
   ```
3. **Create the `production` environment** in both GitHub repositories. Add yourself as a required reviewer and allow only
   `main`. Then add its secrets. Use new values: never copy UAT's.

   | Secret | Pulse | Cadence |
   |---|---|---|
   | `AZURE_CREDENTIALS` (service principal JSON) | yes | yes |
   | `SQL_ADMIN_PASSWORD` | yes | yes |
   | `JWT_SECRET_KEY` (32 characters or more) | yes | yes |
   | `GUEST_SIGNING_KEY` (32 or more, not the JWT key) | | yes |
   | `EMAIL_CONNECTION_STRING` | no, Pulse email needs no key | yes |
   | `BOOTSTRAP_SECRET` | yes | |
   | `STAFF_IDENTITY_ACCOUNTS_JSON`, with `controller1`, `planner1` and `orgadmin1` | yes | |
   | `AZURE_SQL_CONNECTION_STRING` | after step 2 | after step 2 |
   | `AZURE_STATIC_WEB_APPS_API_TOKEN` | after step 2 | after step 2 |

   No variables are needed: the production addresses are in the workflows.

## 2. Create the servers

Pulse first, then Cadence, whose settings point at Pulse.

1. Run **Deploy Infrastructure** with `prod` and **what_if** on. Everything should be a create.
2. Run it again with what_if off.
3. Add the last two secrets. The connection string is in the web app's settings
   (`ConnectionStrings__DefaultConnection`); the token comes from:
   ```powershell
   az staticwebapp secrets list -n stapp-pulse-prod -g rg-pulse-prod-centralus --query properties.apiKey -o tsv
   ```

## 3. Deploy the apps

1. Check that [#1046](https://github.com/dynamisinc/pulse/pull/1046) is merged. Without it a brief database fault can send
   players to the login page.
2. Run **Deploy Backend** with `production` in each repository. Both check their own health at the end.
3. **Cadence: do the first-account step now**, before step 4. It is in `docs/deployment/PRODUCTION_LAUNCH.md` in the Cadence
   repository.
4. Run **Deploy Frontend** with `production` in each repository.

## 4. Point the addresses at production

`cadence.cobrasoftware.com` points at the **UAT** site today and shows a certificate error. `pulse.cobrasoftware.com` has no
record.

1. Get each site's host name: `az staticwebapp show -n <static web app> -g <resource group> --query defaultHostname -o tsv`
2. At the DNS provider, change the `cadence` CNAME and add a `pulse` CNAME.
3. Bind each one: `az staticwebapp hostname set -n <static web app> -g <resource group> --hostname <address>`. The certificate
   is issued automatically.
4. In Pulse, set `staticWebAppCustomDomain = 'pulse.cobrasoftware.com'` in `prod.bicepparam`.

## 5. Set up the demo exercise

1. Create it with `POST /api/ops/bootstrap-exercise`, as in
   [the UAT steps](features/login/06-uat-goLive-config-runbook.md), with `hostname` set to
   `app-pulse-api-prod-dynamis.azurewebsites.net`. Assign `controller1` and `planner1`, and
   `orgadmin1` with the role `orgAdmin`. Production creates no organization admin by itself, and step 6 needs one.
2. Put its id in `endLockedExerciseIds` in `prod.bicepparam` and run **Deploy Infrastructure**. This restarts the API.
3. Add a firewall rule for your computer on `sql-pulse-prod-dynamis`.
4. Load the demo: `pwsh scripts/prod/Invoke-DemoReset.ps1 -ExerciseId <id> -WhatIf`, then without `-WhatIf`.
5. In Pulse, open the run sheet, choose **Connect Cadence** and make a key. Paste it into the exercise's settings in
   production Cadence. Fire one test inject, then reset **both** apps.

## 6. Turn on the AI

Production starts with the built-in stand-in, which makes no outside calls. The live model needs its own signature:
[`PROVIDER-GOVERNANCE.md`, amendment 3](features/engine-runtime/PROVIDER-GOVERNANCE.md#amendment-3-production-not-signed). It
says exactly what is approved. Allow a day before the rehearsal, because the turn-on restarts the API.

1. **Collect the evidence**, once step 2 has created the servers. In PowerShell, from the repository root:
   ```powershell
   $rg = 'rg-pulse-prod-centralus'; $ai = 'aif-pulse-prod-dynamis'
   $scope = az cognitiveservices account show -n $ai -g $rg --query id -o tsv
   $app = az webapp identity show -n app-pulse-api-prod-dynamis -g $rg --query principalId -o tsv
   # a: expect "Cognitive Services OpenAI User"
   az role assignment list --assignee $app --scope $scope --query "[].roleDefinitionName" -o tsv
   # b: expect true, centralus
   az cognitiveservices account show -n $ai -g $rg --query "{keysDisabled:properties.disableLocalAuth, location:location}"
   # c: expect gpt-5.4-mini, 2026-03-17, NoAutoUpgrade
   az cognitiveservices account deployment show -n $ai -g $rg --deployment-name ambient --query "{model:properties.model.name, version:properties.model.version, upgrade:properties.versionUpgradeOption}"
   # d and e: give yourself access, wait a few minutes, then run the live tests (under $1)
   az role assignment create --role "Cognitive Services OpenAI User" --assignee (az ad signed-in-user show --query id -o tsv) --scope $scope
   $env:PULSE_LIVE_FOUNDRY_ENDPOINT = "https://$ai.cognitiveservices.azure.com/"
   dotnet test src/Pulse.Core.Tests -c Release -s eval/live-provider.runsettings --logger "console;verbosity=detailed" --filter "FullyQualifiedName~LiveInjectionRedTeamTests|FullyQualifiedName~MeasuredCostLatencyTests"
   ```
   To find problems early, run d and e against UAT first: leave `PULSE_LIVE_FOUNDRY_ENDPOINT` unset and grant yourself the
   role on `aif-pulse-uat`.
2. **Sign.** Fill in amendment 3 and, in the same pull request, set its four values to `true` in `prod.bicepparam`.
3. **Add the `PULSE_ALERT_OWNER_EMAIL` secret** to the `production` environment. The deployment fails without it.
4. **Run Deploy Infrastructure** with `prod`, **what_if** first. Expect three changed app settings (`Generation__Provider` and
   the two attestations) and the new alert rules. Stop if it shows anything else.
5. **Send a test alert** (Azure portal, **Monitor**, **Alerts**, **Action groups**, **Test**) and check that the email arrives.
6. **Allow live AI in the organization** ([#1050](https://github.com/dynamisinc/pulse/pull/1050)). Sign in as `orgadmin1`.
   You start in the exercise, as a planner: check that **Exercise Settings > Live AI** is on. Then select the exercise badge in
   the header, choose **Back to organization**, open **Exercise Management** and turn on **Allow live AI in this
   organization**. It can start off, and until it is on the engine drafts nothing.
7. **Run the demo reset** with `-AllowLiveProvider`. Then approve one AI draft in the console and check that it appears in the
   feed.

## Check before anyone relies on it

- Both sites open at their own address with a valid certificate.
- A staff member and a player can sign in to Pulse, and a post appears live on a second screen.
- In Cadence, the conduct page says it is connected, and a fired inject shows in a second window without a refresh.
- A social inject fired in Cadence appears in Pulse once.
- An invitation email arrives. Pulse and Cadence use Azure's shared senders, limited to 5 emails a minute and 10 an hour per
  subscription and **shared with UAT**. Give players sign-in cards, not emails, until a verified sending domain is set up.
- A photo upload works in both apps.

## Later deployments

Deploy to UAT by merging, check it there, then run the backend and frontend workflows for `production`. Do not run them during
an exercise: a restart drops the engine's state, and the demo reset must run again.

**If a deployment goes wrong:** choose **Re-run all jobs** on the last good production run. That puts back the code, not the
database. To put back data, keep the database's name, because the app, the deployments and the migrations all use it:
stop the web app, restore to a point in time as `sqldb-pulse-prod-restored`, rename `sqldb-pulse-prod` to
`sqldb-pulse-prod-old` and the restored one to `sqldb-pulse-prod` (`az sql db rename`), then start the app and run the demo
reset. Keep the old database until the restored one is checked.

## After the demo

- Remove `BOOTSTRAP_SECRET` and run **Deploy Infrastructure**. That turns off the setup routes (#911); the demo reset needs them,
  so add it back before another reset.
- Set `WordPermitPerMinute` and `ParticipantLoginPerMinute` back to their defaults, as `OPERATE.md` says.
