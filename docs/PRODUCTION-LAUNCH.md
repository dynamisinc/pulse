# Production launch: Pulse, and Cadence beside it

**Status:** Written 2026-12-25. **Not run yet.** Correct this file as you go.

Production runs one server, and [each exercise has its own site address](features/exercise-isolation/EXERCISE-ADDRESS-HOSTING-OPTIONS.md).
Step 5 sets up four exercises: one that only holds the staff accounts, two rehearsals, and the demo.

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

Production has **its own subscription**, so that its costs are separate. UAT stays in Shared SandBox. The deployments refuse
to put production there.

**The short way:** [`scripts/prod/setup-azure.sh`](../scripts/prod/setup-azure.sh) does parts 2, 4 and 5 for both apps, except
the two secrets that only exist after the servers do. Run it in Azure Cloud Shell (Bash). It generates new secrets, sends them
straight to GitHub without showing them, deploys nothing, and can be run again. Do parts 1, 3 and 6 by hand.

1. **Check the subscription.** You need **Owner** on it. Every command below uses `$sub`. Keep the id out of this repository,
   which is public.
   ```powershell
   az login --tenant <production tenant>
   $sub = '<production subscription id>'
   az account set --subscription $sub
   az rest --method get --url "https://management.azure.com/subscriptions/${sub}?api-version=2022-12-01" --query subscriptionPolicies.quotaId -o tsv
   ```
   The last command prints the offer. `EnterpriseAgreement` or pay-as-you-go is fine. `MSDNDevTest` is for development and
   testing only. Credit offers (`MSDN`, `MPN`, `FreeTrial`, `AzurePass`, `Sponsored`) are not suitable: most cannot raise their
   AI limits. With `CSP`, only the partner can ask for a higher AI limit.
2. **Turn on the Azure services** the servers need. The deployment accounts cannot, because they only have rights on the
   resource groups. Wait until all say `Registered`, usually a few minutes.
   ```powershell
   $services = 'Web','Sql','Storage','OperationalInsights','Insights','AlertsManagement','Communication','CognitiveServices','ManagedIdentity'
   $services | ForEach-Object { az provider register --namespace "Microsoft.$_" }
   $services | ForEach-Object { "$_ " + (az provider show --namespace "Microsoft.$_" --query registrationState -o tsv) }
   ```
3. **Ask Microsoft for capacity, first thing.** Quotas do not come over from Shared SandBox, whose App Service limit was zero
   for every size above B1 until Microsoft approved a request ([load test report](demo/LOAD-TEST-REPORT.md)). Nothing can be
   deployed until this is approved. Some requests are approved within minutes; the rest become a support ticket.

   | What | Where | Needed |
   |---|---|---|
   | Pulse server | portal, **Quotas**, **App Service**, Central US | **P1v3**: 1 |
   | A larger Pulse server, if the load needs it | same | **P2v3**: 1 |
   | Cadence server | same | **B1**: 1 |
   | AI models | [Foundry portal](https://ai.azure.com), **Manage**, **Quota** | Data Zone Standard, thousands of tokens a minute: **100** for `gpt-5.4-mini`. `gpt-5.4` is not needed: the engine does not use it |

   Add what the subscription already uses. Give the new limit, not the increase, and only ask where the limit is lower. To see
   the AI limits:
   ```powershell
   az cognitiveservices usage list -l centralus --query "[?contains(name.value, 'DataZoneStandard') && contains(name.value, '5.4')].{name:name.value, used:currentValue, limit:limit}" -o table
   ```
   The first deployment creates the AI model, so it fails without that quota even while live AI is off. Also check that the
   subscription may create databases in Central US. This must list some sizes:
   ```powershell
   az sql db list-editions -l centralus --edition GeneralPurpose -o table
   ```
4. **Create both resource groups and one deployment account for each.** Do not reuse UAT's accounts. Without the second role on
   Pulse the whole deployment fails.
   ```powershell
   az group create -n rg-pulse-prod-centralus -l centralus --tags Environment=prod Application=pulse ManagedBy=Bicep
   az group create -n rg-cadence-prod-centralus -l centralus --tags Environment=prod Application=cadence ManagedBy=Bicep
   $rgs = "/subscriptions/$sub/resourceGroups"
   az group create -n rg-deploy-prod-centralus -l centralus --tags Environment=prod Application=deployment
   foreach ($app in 'pulse', 'cadence') {
     $id = az identity create -n "id-$app-prod" -g rg-deploy-prod-centralus -l centralus | ConvertFrom-Json
     az identity federated-credential create --name github --identity-name "id-$app-prod" -g rg-deploy-prod-centralus `
       --issuer https://token.actions.githubusercontent.com --subject "repo:dynamisinc/${app}:environment:production" --audiences api://AzureADTokenExchange
     $roles = if ($app -eq 'pulse') { 'Contributor', 'User Access Administrator' } else { , 'Contributor' }
     foreach ($role in $roles) {
       az role assignment create --assignee-object-id $id.principalId --assignee-principal-type ServicePrincipal --role $role --scope "$rgs/rg-$app-prod-centralus"
     }
     "$app AZURE_CLIENT_ID: $($id.clientId)"
   }
   ```
   These are managed identities that trust the GitHub `production` environment. They need no right to register applications,
   and there is no password to keep or renew. If GitHub's sign-in is refused with a subject that has numbers in it
   (`repo:owner@123/...`), add a second credential with that subject; the script adds both.
5. **Create the `production` environment** in both GitHub repositories. Add yourself as a required reviewer and allow only
   `main`. Then add its secrets. Use new values: never copy UAT's.

   | Secret | Pulse | Cadence |
   |---|---|---|
   | `AZURE_CLIENT_ID` (printed above), `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` | yes | yes |
   | `SQL_ADMIN_PASSWORD` | yes | yes |
   | `JWT_SECRET_KEY` (32 characters or more) | yes | yes |
   | `GUEST_SIGNING_KEY` (32 or more, not the JWT key) | | yes |
   | `SQL_ENTRA_ADMIN_LOGIN`, `SQL_ENTRA_ADMIN_OBJECT_ID` (below) | yes | no, they are in `prod.bicepparam` |
   | `BOOTSTRAP_SECRET` | yes | |
   | `STAFF_IDENTITY_ACCOUNTS_JSON`, with `controller1`, `planner1` and `orgadmin1` | yes | |
   | `AZURE_SQL_CONNECTION_STRING` | after step 2 | after step 2 |
   | `AZURE_STATIC_WEB_APPS_API_TOKEN` | after step 2 | after step 2 |

   No variables are needed: the production addresses are in the workflows.

   The two `SQL_ENTRA_ADMIN` values name the person who may open the database with their own Azure sign-in. Production's
   tenant is not UAT's, so UAT's values do not work. Print them while signed in to the production tenant, and check that
   Cadence's `prod.bicepparam` has the same ones:
   ```powershell
   az ad signed-in-user show --query "{login:userPrincipalName, objectId:id}"
   ```
6. **Set a budget** for the production resource groups, with an email alert: see [Costs](#costs). A new subscription can take up to 48 hours
   before budgets work.

## 2. Create the servers

Pulse first, then Cadence, whose settings point at Pulse.

1. Run **Deploy Infrastructure** with `prod` and **what_if** on. Everything should be a create.
2. Run it again with what_if off.
3. Add the last two secrets. [`scripts/prod/finish-setup.sh`](../scripts/prod/finish-setup.sh) does it for both apps, in Cloud
   Shell. By hand: the connection string is in the web app's settings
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

Run `scripts/prod/finish-setup.sh` again: it prints the records to set and, once they are right, does part 3. By hand:

1. Get each site's host name: `az staticwebapp show -n <static web app> -g <resource group> --query defaultHostname -o tsv`
2. At the DNS provider, change the `cadence` CNAME and add a `pulse` CNAME.
3. Bind each one: `az staticwebapp hostname set -n <static web app> -g <resource group> --hostname <address>`. The certificate
   is issued automatically.
4. In Pulse, set `staticWebAppCustomDomain = 'pulse.cobrasoftware.com'` in `prod.bicepparam`.

## 5. Set up the exercises

A ready-made scenario loads only while an exercise is in **build**, and no exercise goes back to build. So each rehearsal and
the demo are separate exercises:

| Exercise | Address | Made by |
|---|---|---|
| Setup: staff accounts only, players never see it | `app-pulse-api-prod-dynamis.azurewebsites.net` | the bootstrap call; it is live at once |
| Demo | `pulse.cobrasoftware.com` | `orgadmin1`; starts in build |
| Rehearsal | `rehearsal.pulse.cobrasoftware.com` | `orgadmin1`; starts in build |
| Second rehearsal | `rehearsal2.pulse.cobrasoftware.com` | `orgadmin1`; starts in build |

Do this at least a day before the first rehearsal, **in this order**. Do not set `VITE_SEND_SITE_ADDRESS` before part 3: until then
the site opens the setup exercise, which is how `orgadmin1` gets in.

1. **Setup exercise.** `POST /api/ops/bootstrap-exercise`, as in
   [the UAT steps](features/login/06-uat-goLive-config-runbook.md), with `hostname` set to
   `app-pulse-api-prod-dynamis.azurewebsites.net` and a neutral name such as `Setup`. Assign `controller1` and `planner1`, and
   `orgadmin1` with the role `orgAdmin`. Production creates no organization admin by itself.
2. **The other three.** Sign in at `https://pulse.cobrasoftware.com/staff/login` as `orgadmin1`. Select the exercise badge in the
   header, choose **Back to organization**, open **Exercise Management** and create all three. **Type the full host name from the
   table:** it cannot be changed later. `orgadmin1` becomes a planner in each. Assign `controller1`, `planner1` and the other
   staff to all three. Note their ids.
3. **Let each site open its own exercise:**
   ```bash
   gh variable set VITE_SEND_SITE_ADDRESS --env production --body true --repo dynamisinc/pulse
   ```
   Then run **Deploy Frontend** with `production`. Open all three addresses: each must name its own exercise. The rehearsal
   addresses need their own CNAMEs, `rehearsal.pulse` and `rehearsal2.pulse`; `finish-setup.sh` prints and connects them. Three
   addresses need the Standard site plan, so run **Deploy Infrastructure** with `staticWebAppSku = 'Standard'` before that.
4. **Server settings, in one pull request:** in `prod.bicepparam`, put the demo's id in `endLockedExerciseIds` and
   `<rehearsal id>=https://rehearsal.pulse.cobrasoftware.com,<second id>=https://rehearsal2.pulse.cobrasoftware.com` in
   `exerciseSites`. Run **Deploy Infrastructure**. This restarts the API. Without the second value the rehearsals' join links
   open the demo.
5. **Load the scenario** in each, while it is in build: **Exercise Settings > Ready-made scenarios**. Load the demo's on the day
   or the day before, because its opening posts are dated back from the load.
6. **Connect Cadence**, once per exercise: open the run sheet in Pulse, choose **Connect Cadence**, make a key and paste it into
   the settings of the matching exercise in production Cadence.
   **One sign-in for staff:** `bash scripts/open-in-pulse.sh production <subscription id>` in Cloud Shell turns on **Open in Pulse**.
   It restarts both APIs. Each person needs the same email address in both apps, a staff role on the exercise in Pulse, and one
   emailed check in Cadence. `controller1`, `planner1` and `orgadmin1` have no email address, so invite people instead
   ([how](OPERATE.md#adding-staff-invite-575b)).
7. **On the day:** a planner stages the exercise, which lets players in to wait, and the controller running it starts it.
   Neither happens before then: a started exercise never goes back to build.

**Never run `Invoke-DemoReset.ps1` on any of them.** It loads an older story, and it cannot undo a rehearsal. Another rehearsal
needs a new exercise with its own address.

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
   $env:PULSE_LIVE_FOUNDRY_AMBIENT_ONLY = '1'  # production has no gpt-5.4
   dotnet test src/Pulse.Core.Tests -c Release -s eval/live-provider.runsettings --logger "console;verbosity=detailed" --filter "FullyQualifiedName~LiveInjectionRedTeamTests|FullyQualifiedName~MeasuredCostLatencyTests"
   ```
   To find problems early, run d and e against UAT first: leave both `PULSE_LIVE_FOUNDRY` values unset and grant yourself the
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
7. **Check it at the start of the first rehearsal.** The engine drafts nothing until the exercise is live. With the scenario
   loaded, a planner stages the exercise, then `controller1` starts it, approves one AI draft in the console and checks that it
   appears in the feed. Only a controller can approve, not `orgadmin1`. Starting cannot be undone, so do not test in the demo.

## Check before anyone relies on it

- Both sites open at their own address with a valid certificate.
- A staff member and a player can sign in to Pulse, and a post appears live on a second screen.
- In Cadence, the conduct page says it is connected, and a fired inject shows in a second window without a refresh.
- A social inject fired in Cadence appears in Pulse once.
- An invitation email arrives from each app. Both use Azure's shared sender, limited to 5 emails a minute and 10 an hour for the
  **whole subscription**, so Pulse and Cadence share those 10. UAT has its own. The limit cannot be raised; a verified sending
  domain starts at 30 a minute and 100 an hour. Until there is one, give players sign-in cards, not emails.
- A photo upload works in both apps.

## Costs

- **Budget:** $500 a month for both apps. Azure's list prices for Central US on 2026-12-29, for a 730-hour month:

  | | Pulse | Cadence |
  |---|---|---|
  | Server | P1v3, $124 | B1, $13 |
  | Database | S3, $147 | S2, $74 |
  | Site | Standard, $9 (three addresses) | Free |

  That is **$367**. AI use, email, logs and file storage come on top. AI measured about $0.61 for each hour of exercise.
- **Changing a database's size:** `sqlDtus` in `prod.bicepparam` (50 = S2, 100 = S3, 200 = S4 at $294), then **Deploy
  Infrastructure**. Connections drop for a moment at the end, so never during an exercise.
- **Per app:** in the portal, open the production subscription, **Cost analysis**, and group by **Resource group name** or by
  the tag **Application** (`pulse` or `cadence`). Costs appear within 8 to 24 hours.
- **Alert:** `bash scripts/prod/spending-alert.sh <subscription id> 500` emails you when both apps together reach 80% of that
  amount, and when Azure expects the month to end above it. It does not stop anything.
- **Per customer:** Azure cannot show this, because customers are organizations inside the same servers and database. The
  servers cost the same however many customers use them, so split that cost by a rule, such as exercises held. A customer who
  needs an exact bill needs their own servers in their own resource group.

## Email has an end date

Microsoft retires the email service both apps use on **2028-09-30**. New ones can still be created, but
[Microsoft says](https://learn.microsoft.com/azure/communication-services/acs-retirement-and-breaking-changes-guide) that can
change at any time, so create production's soon. If step 2 is refused on it, set `deployCommunication = false` in that app's
`prod.bicepparam`: everything except email then works.

## Later deployments

Deploy to UAT by merging, check it there, then run the backend and frontend workflows for `production`. Do not run them during
an exercise: a restart drops live connections and the engine's unsaved state.

**If a deployment goes wrong:** choose **Re-run all jobs** on the last good production run. That puts back the code, not the
database. To put back data, keep the database's name, because the app, the deployments and the migrations all use it:
stop the web app, restore to a point in time as `sqldb-pulse-prod-restored`, rename `sqldb-pulse-prod` to
`sqldb-pulse-prod-old` and the restored one to `sqldb-pulse-prod` (`az sql db rename`), then start the app. Keep the old database until the restored one is checked.

## After the demo

- Remove `BOOTSTRAP_SECRET` and run **Deploy Infrastructure**. That turns off the setup routes (#911).
- Set `WordPermitPerMinute` and `ParticipantLoginPerMinute` back to their defaults, as `OPERATE.md` says.
