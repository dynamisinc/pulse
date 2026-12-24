# Runbook: give a second exercise its own address on UAT

**Issues:** #938 (AC 5), #322
**Status:** DRAFT. The hosting option is not chosen, and no step here has been run as a sequence.
**Decision note:** [`EXERCISE-ADDRESS-HOSTING-OPTIONS.md`](EXERCISE-ADDRESS-HOSTING-OPTIONS.md)

Steps marked **[All]** apply whichever option Tom picks. **[A]** is an API host name per exercise, **[B]** the Static
Web App linked backend, **[C]** Azure Front Door. Delete the unused ones after the decision.

## Before you start

- **Tom has decided** the hosting option, the names, who edits DNS, and the cost.
- **Pick a quiet time.** Step 5 restarts the API. A restart drops the in-memory engine state of **every** exercise, the
  demo exercise included. Never do it during a run or a deploy.
- **You need** `az login` with Contributor on `rg-pulse-uat-centralus`, an org-admin staff sign-in, and database access
  for step 3 only.
- **The API must be deployed first**, with `Authentication__ExerciseSites`. [A]'s site-to-API mapping is deployed in step 5.
- Run `pwsh scripts/uat/Test-DemoReady.ps1` and keep the output, to compare at the end.

Set these once. The commands are PowerShell.

```powershell
$RG = 'rg-pulse-uat-centralus'; $APP = 'app-pulse-api-uat-dynamis'; $SWA = 'stapp-pulse-uat'
$ZONE = '<your-uat-domain>'
$SITE = "<second-name>.$ZONE"            # what people open
$API  = "<second-name>-api.$ZONE"        # [A] only
$DEMOAPI = "<demo-name>-api.$ZONE"       # [A] only: the demo exercise's new API address
$DEMOID = 'a72df119-81f2-48e3-acf6-c5d07a7682eb'   # check it against uat.bicepparam
```

## 1. DNS and certificates

### [All, except C] Site address

Add a CNAME from `$SITE` to the Static Web App's own host name, then bind it. The certificate is issued automatically.

```powershell
az staticwebapp show -g $RG -n $SWA --query defaultHostname -o tsv
az staticwebapp hostname set -g $RG -n $SWA --hostname $SITE
az staticwebapp hostname list -g $RG -n $SWA -o table
```

Wait for `Ready`. The Free plan allows **two** custom domains and one is already used. A third site needs Standard.

### [A] API addresses

These are the host-name steps in [`tools/Pulse.LoadTest/README.md`](../../../tools/Pulse.LoadTest/README.md), "Before
Saturday". Do them for `$API` and again for `$DEMOAPI`.

```powershell
az webapp show -g $RG -n $APP --query customDomainVerificationId -o tsv
```

Add two DNS records for each name. In GoDaddy, enter the name **without** the zone, or it is added twice:

| Type | Name | Value |
|---|---|---|
| CNAME | `<name>-api` | `app-pulse-api-uat-dynamis.azurewebsites.net`, directly, with no proxy in between |
| TXT | `asuid.<name>-api` | the verification id printed above |

```powershell
az webapp config hostname add -g $RG --webapp-name $APP --hostname $API
az webapp config ssl create -g $RG --name $APP --hostname $API
az webapp config ssl bind -g $RG --name $APP --ssl-type SNI --certificate-thumbprint '<thumbprint from the create>'
curl.exe -s "https://$API/health"
curl.exe -s -o NUL -w '%{http_code}' "https://$API/api/exercise-context"
```

Expect `Healthy`, then `404` (no exercise is bound to it yet).

### [B] Linked backend

Move the Static Web App to Standard and link the App Service. **Linking blocks the App Service's own address** until you
delete the "Azure Static Web Apps (Linked)" sign-in provider and choose "Remove authentication". The live feed still
needs the [A] API addresses, so the second exercise needs two names: `$SITE` and `$API`. Write the full steps only if this option is chosen.

### [C] Front Door

Create the profile, the two origins (site and API) and the routes for `/api/*`, `/hubs/*` and everything else. Leave the
API's origin host header blank. Turn caching off for `/api/*` and `/hubs/*`. Bind `$SITE` to the App Service with its
`asuid` TXT record. Add the `_dnsauth` TXT record, wait for the certificate, and only then point the `$SITE` CNAME at
Front Door. Trust Front Door's address ranges and raise `ForwardLimit`, then test the per-IP limits. Write the full steps
only if this option is chosen.

## 2. [All] Create the second exercise

Create it from the org-scope console or with `POST /api/org/exercises`. Set the host name **at creation**, because the
app cannot change it afterwards:

- **[A]** use `$API`
- **[B] / [C]** use `$SITE`

Note the new exercise id:

```powershell
$SECONDID = '<the new exercise id>'
```

Then add its content and roster as usual. **Assign `controller1`** to it as a controller: a new exercise has only its
creator, and the step 6 script signs in as `controller1`. Move the exercise to live before step 6: participants
are refused while it is in build, and see only the pre-start page while it is staged. Do not send any links until step 6 passes.

## 3. [All] Give the demo exercise its new address beside the old one

Keep `Hostname` as the App Service address. The UAT scripts and the bootstrap endpoint use it, and it is the fallback
until 12 Jan. Put the new address in `BrandedDomain`. No screen or API sets this yet.

- **[A]** the value is `$DEMOAPI`
- **[B] / [C]** the value is the demo site's own address

Enter the bare lower-case host name, with no `https://` and no slash. Use the Azure portal's Query editor on
`sqldb-pulse-uat`, signed in as the server's Entra admin; it may ask you to allow your IP address. With `sqlcmd`, add
`-I`, or the update fails on this table's filtered indexes.

```sql
-- Must return no rows: a name that matches two exercises resolves to neither.
SELECT Id, Name FROM Exercises WHERE Hostname = '<new address>' OR BrandedDomain = '<new address>';

UPDATE Exercises SET BrandedDomain = '<new address>'
WHERE Id = '<demo exercise id>' AND BrandedDomain IS NULL;   -- expect exactly 1 row
```

It takes effect at once, with no restart. Both addresses now resolve to the demo exercise.

## 4. [All] Record the settings in the repo

An infra run replaces the whole settings list, so a value set only by hand is lost. In
`infrastructure/parameters/uat.bicepparam`, by pull request:

- `param exerciseSites = '<second exercise id>=https://<site address>'`
- `param additionalSiteOrigins = ['https://<site address>']`
- `endLockedExerciseIds`: add the second id after the one already there, separated by a comma
- **[A]** the CORS list for the API, using the parameter that option's build adds

## 5. [All] Apply the settings by hand, in one restart

Do this at the quiet time. One command sets both, so the API restarts once. The End lock needs the **full** list, the
demo exercise included. **This replaces the lock list, so a missing variable would unlock the demo exercise.** The first
block shows an error if an id is not valid, then prints the current values. Do not run the second block after an error.

```powershell
[guid]::Parse($DEMOID), [guid]::Parse($SECONDID), $SITE
az webapp config appsettings list -g $RG -n $APP --query "[?name=='Lifecycle__EndLockedExerciseIds' || name=='Authentication__ExerciseSites']" -o table
```

```powershell
az webapp config appsettings set -g $RG -n $APP -o none --settings "Authentication__ExerciseSites=$SECONDID=https://$SITE" "Lifecycle__EndLockedExerciseIds=$DEMOID,$SECONDID"
```

If the first block shows other ids or sites, include them in the second.

Media (videos and brand icons) reads from blob storage. Until the next infra run applies `additionalSiteOrigins`, add the
site by hand:

```powershell
az storage account blob-service-properties cors-rule add -g $RG --account-name stpulseuat --allowed-origins "https://$SITE" --allowed-methods GET HEAD OPTIONS --allowed-headers Range --exposed-headers Accept-Ranges Content-Length Content-Range --max-age 3600
```

**[A]** Deploy the site with the mapping **first**: merge it, or run the Deploy Frontend workflow, and wait for it to
finish. Without the mapping, the second site calls the old API address and would show the demo exercise. Then allow the
site to call the API, in the same quiet window. Treat it as another restart:

```powershell
az webapp cors add -g $RG -n $APP --allowed-origins "https://$SITE"
```

**Why End is locked:** an ended exercise cannot be reopened, so one stray End would lose it for the demo (#941).

## 6. [All] Check

| Check | Expected |
|---|---|
| `https://$API/api/exercise-context` ([B]/[C]: `https://$SITE/api/exercise-context`) | The second exercise's id |
| The demo exercise's new address, `/api/exercise-context` | The demo exercise's id |
| The old App Service address, `/api/exercise-context` | Still the demo exercise's id |
| Open both sites in two browser windows | Each shows its own exercise name, brand and posts |
| Copy a join link from the second exercise's roster | Starts with `https://$SITE/join/` |
| Copy a join link from the demo exercise's roster | Starts with the demo site's address, as before |
| Use a second-exercise link on the demo site | Refused |
| Post in one exercise with both feeds open | Appears live in that exercise only |
| Play a video on the second site | Plays and seeks |
| Sign in from two different networks ([C] above all) | Each has its own sign-in limit |
| API log after the restart | No warning that names `Authentication:ExerciseSites` |

Then check the End lock and the demo exercise. The first command must report `End locked` as PASS. It FAILs until the id
is listed. Other lines may fail for the second exercise if it does not use the demo content pack.

```powershell
pwsh scripts/uat/Test-DemoReady.ps1 -ExerciseId $SECONDID
```

```powershell
pwsh scripts/uat/Test-DemoReady.ps1
```

The restart cleared engine state. Before the next rehearsal, follow the reset steps in
[`scripts/uat/README-seed.md`](../../../scripts/uat/README-seed.md).

After the next infra run, repeat the first three checks to confirm the host names and settings survived.

## 7. Roll back

| Problem | Do this |
|---|---|
| The demo site misbehaves | **[A]** Take the mapping out (revert its pull request, or clear its build variable and run the Deploy Frontend workflow by hand) and wait for the deploy. The demo exercise then works as it does today. The second site must not be used meanwhile, because it would show the demo exercise |
| The second exercise's links are wrong | Correct its entry in `Authentication__ExerciseSites` (restarts the API). To turn its links off, keep the id with nothing after it (`<id>=`). Make the same change to `exerciseSites` in `uat.bicepparam`, or the next infra run undoes it. **Do not remove the entry:** its links would then open the demo site. Links are built when shown, so reload the roster. Links already sent do not change |
| The demo exercise's new address must go | **[A]** First move the demo site back to the old API address (first row) and check it, because it is using the new one. Then `UPDATE Exercises SET BrandedDomain = NULL WHERE Id = '<demo exercise id>';` The old address keeps working |
| **[A]** Remove the second API address | Remove the DNS records, then the TLS binding and host name from the App Service |
| **[B]** | Unlink, then delete the sign-in provider separately. Unlinking leaves it in place |
| **[C]** | Point the site's CNAME back at the Static Web App and wait for DNS to spread |

## Repeat for another exercise

Repeat steps 1, 2 and 4 to 6 with a new name. Skip `$DEMOAPI` and step 3. An exercise keeps its host name for good, so
use a fresh name each time.

**Add to every list; never replace one**, or the earlier exercises lose their End lock, links or media. In step 4 that
means `exerciseSites`, `additionalSiteOrigins`, `endLockedExerciseIds` and the [A] CORS list. The step 5 command holds two
exercises; for a third, use:

- `Authentication__ExerciseSites=<second id>=https://<second site>,<third id>=https://<third site>`
- `Lifecycle__EndLockedExerciseIds=<demo id>,<second id>,<third id>`

Blob storage allows only five CORS rules, so let the infra run add later sites to the existing rule.
