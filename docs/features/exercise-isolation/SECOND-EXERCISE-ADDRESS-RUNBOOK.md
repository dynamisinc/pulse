# Runbook: give a second exercise its own address on UAT

**Issues:** #938 (AC 5), #322
**Status:** Written for the decided design. **It has not been run as a sequence yet.**
**Why it works this way:** [`EXERCISE-ADDRESS-HOSTING-OPTIONS.md`](EXERCISE-ADDRESS-HOSTING-OPTIONS.md)

Each exercise has its own **site** address. All sites call **one** API address and tell it which site they are. No new
API address, API DNS record or API certificate is needed.

## The order matters

| Step | What | Why there |
|---|---|---|
| 1 | Merge and deploy the code (**the merge is the deploy, and restarts the API**) | The demo site does not change. The API and site can deploy in either order |
| 2 | Store the demo site's address on the demo exercise | **Before step 6**, or the demo site finds no exercise |
| 3 | Create the second exercise | It needs an id for step 4 |
| 4 | Set the API settings (one restart) | Before step 5 |
| 5 | Empty the App Service CORS list | **After step 4**, or the live feed stops |
| 6 | Turn on the site switch and deploy the site | After step 2 |
| 7 | Bind the second site address | Last, so nobody can open the site early |

If a step is missed, the second site shows nothing. It does not show the demo exercise: the API allows its pages only
when they name their own site. Pages already open from before step 6 name no site, and keep working as they do today.

## Before you start

- **You need** `az login` with Contributor on `rg-pulse-uat-centralus`, an org-admin staff sign-in, rights to set
  variables on the GitHub `uat` environment, database access for step 2, and someone who can edit DNS for step 7.
- **Pick a quiet time.** Steps 1, 4 and 5 restart the API, which drops the in-memory engine state of **every** exercise,
  the demo exercise included. Never do them during a run or a deploy.
- **Do not run Deploy Infrastructure** between step 4 and the merge in step 8. It would undo both settings.
- Run `pwsh scripts/uat/Test-DemoReady.ps1` and keep the output, to compare at the end.

Set these once. The commands are PowerShell.

```powershell
$RG = 'rg-pulse-uat-centralus'; $APP = 'app-pulse-api-uat-dynamis'; $SWA = 'stapp-pulse-uat'
$API = "https://$APP.azurewebsites.net"
$DEMOSITE = 'pulse-uat.cobrasoftware.com'
$SITE = '<slug>.pulse.cobrasoftware.com'           # what people open; Tom picks the slug
$DEMOID = 'a72df119-81f2-48e3-acf6-c5d07a7682eb'   # check it against uat.bicepparam
```

## 1. Deploy the code

Merge the pull request. Both deploy workflows run. Check that the demo site signs in and its live feed updates. Then check
that the **new** API is the one answering, or the later checks can pass by mistake:

```powershell
curl.exe -s -o NUL -w '%{http_code}' -H "X-Pulse-Site: nobody.example.com" "$API/api/exercise-context"
```

It must print `404`. The old API ignores the header and prints `200`.

## 2. Store the demo site's address on the demo exercise

Keep `Hostname` as the App Service address. The UAT scripts, the bootstrap endpoint and already-open pages use it. Put
the site address in `BrandedDomain`. No screen or API sets this yet.

Use the Azure portal's Query editor on `sqldb-pulse-uat`, signed in as the server's Entra admin; it may ask you to allow
your IP address. With `sqlcmd`, add `-I`, or the update fails on this table's filtered indexes. Enter the bare
lower-case host name, with no `https://` and no slash.

```sql
-- Must return no rows: a name that matches two exercises resolves to neither.
SELECT Id, Name FROM Exercises
WHERE Hostname = 'pulse-uat.cobrasoftware.com' OR BrandedDomain = 'pulse-uat.cobrasoftware.com';

UPDATE Exercises SET BrandedDomain = 'pulse-uat.cobrasoftware.com'
WHERE Id = '<demo exercise id>' AND BrandedDomain IS NULL;   -- expect exactly 1 row
```

It takes effect at once, with no restart. **Do not go on until this prints the demo exercise's id:**

```powershell
curl.exe -s -H "X-Pulse-Site: $DEMOSITE" "$API/api/exercise-context"
```

A 404 means the address is not stored. From now on nobody can create an exercise with this address: the app refuses it.

## 3. Create the second exercise

Create it from the org-scope console or with `POST /api/org/exercises`. Set its host name to `$SITE` **at creation**,
because the app cannot change it afterwards. Enter the full name, not only the slug: `ExerciseAddresses__BaseDomain` is not
set on UAT, so a bare slug would not resolve. Note the new id:

```powershell
$SECONDID = '<the new exercise id>'
```

Add its content and roster as usual. **Assign `controller1`** to it as a controller: a new exercise has only its creator,
and the check script signs in as `controller1`. Move the exercise to live before step 9: participants are refused while
it is in build, and see only the pre-start page while it is staged. Do not send any links until step 9 passes.

```powershell
curl.exe -s -H "X-Pulse-Site: $SITE" "$API/api/exercise-context"
```

Expect the second exercise's id. **The exercise is reachable at the API from now on,** before its site exists: anyone who
knows its address can read its name and status and try to sign in. Do not put anything sensitive in its name.

## 4. Set the API settings, in one restart

The End lock needs the **full** list, the demo exercise included. **This replaces the lock list, so a missing variable
would unlock the demo exercise.** The first block shows an error if an id is not valid, then prints the current values.
Do not run the second block after an error.

```powershell
[guid]::Parse($DEMOID), [guid]::Parse($SECONDID), $SITE
az webapp config appsettings list -g $RG -n $APP --query "[?name=='Lifecycle__EndLockedExerciseIds' || name=='Authentication__ExerciseSites' || name=='Cors__AppOwned']" -o table
```

```powershell
az webapp config appsettings set -g $RG -n $APP -o none --settings "Cors__AppOwned=true" "Authentication__ExerciseSites=$SECONDID=https://$SITE" "Lifecycle__EndLockedExerciseIds=$DEMOID,$SECONDID"
```

Until step 5 is done, both the API and App Service answer CORS, so the demo site's live feed may drop. That is not yet a
failed rollout: finish step 5 before judging it.

If the first block shows other ids or sites, include them in the second. Wait for `curl.exe -s "$API/health"` to answer
`Healthy`.

**Why End is locked:** an ended exercise cannot be reopened, so one stray End would lose it for the demo (#941).

## 5. Empty the App Service CORS list

While this list is not empty it overrides the API's own answer, so the second site stays refused. Go straight on from
step 4. This restarts the API too.

```powershell
az webapp cors remove -g $RG -n $APP --allowed-origins "https://$DEMOSITE"
az webapp cors show -g $RG -n $APP
```

`allowedOrigins` must be an empty list. If other addresses are listed, remove them the same way. Wait until
`curl.exe -s "$API/health"` answers `Healthy` again, then check both sites:

```powershell
foreach ($s in $DEMOSITE, $SITE) { curl.exe -s -i -X OPTIONS -H "Origin: https://$s" -H "Access-Control-Request-Method: GET" -H "Access-Control-Request-Headers: authorization,x-pulse-site" "$API/api/session" | Select-String '^HTTP|access-control' }
```

Each must show its own address in **one** `Access-Control-Allow-Origin` line and `true` in **one**
`Access-Control-Allow-Credentials` line. If the demo site's answer is still wrong after a second
try, roll back at once (last section). A newly created exercise can take up to a minute to be allowed.

Reload the demo site and check that a new post appears live.

## 6. Turn on the site switch

```powershell
gh variable set VITE_SEND_SITE_ADDRESS --env uat --body true --repo dynamisinc/pulse
gh workflow run deploy-frontend.yml --repo dynamisinc/pulse -f environment=uat
```

Wait for the workflow, reload the demo site, and check that it signs in, shows its exercise and updates live.

## 7. Bind the second site address

Add **one** DNS record at GoDaddy: a CNAME named `<slug>.pulse` to the Static Web App's own host name. Enter the name
without `.cobrasoftware.com`, or it is added twice. Then bind it; the certificate is issued automatically.

```powershell
az staticwebapp show -g $RG -n $SWA --query defaultHostname -o tsv
az staticwebapp hostname set -g $RG -n $SWA --hostname $SITE
az staticwebapp hostname list -g $RG -n $SWA -o table
```

Wait for `Ready`. The Free plan allows **two** custom domains and one is already used. A third site needs Standard,
$9 a month. Change `sku` in `infrastructure/modules/staticwebapp.bicep` in the same pull request as step 8: it says Free
today, so the next infra run would try to put the plan back.

Media (videos and brand icons) reads from blob storage, which has its own list. Until the next infra run applies step 8,
add the site by hand:

```powershell
az storage account blob-service-properties cors-rule add -g $RG --account-name stpulseuat --allowed-origins "https://$SITE" --allowed-methods GET HEAD OPTIONS --allowed-headers Range --exposed-headers Accept-Ranges Content-Length Content-Range --max-age 3600
```

## 8. Record the settings in the repo

An infra run replaces the whole settings list and the CORS list, so a value set only by hand is lost. In
`infrastructure/parameters/uat.bicepparam`, by pull request:

- `param appOwnsCors = true`
- `param exerciseSites = '<second exercise id>=https://<site address>'`
- `param additionalSiteOrigins = ['https://<site address>']`
- `endLockedExerciseIds`: add the second id after the one already there, separated by a comma

After the next infra run, repeat the checks in step 5 and the first three in step 9.

## 9. Check

| Check | Expected |
|---|---|
| `curl.exe -s "$API/api/exercise-context"`, no header | Still the demo exercise's id |
| The same with `-H "X-Pulse-Site: $SITE"` | The second exercise's id |
| The same with `-H "X-Pulse-Site: nobody.example.com"` | 404, never the demo exercise |
| Open both sites in two browser windows | Each shows its own exercise name, brand and posts |
| Copy a join link from the second exercise's roster | Starts with `https://$SITE/join/` |
| Copy a join link from the demo exercise's roster | Starts with the demo site's address, as before |
| Use a second-exercise link on the demo site | Refused |
| Post in one exercise with both feeds open | Appears live in that exercise only |
| Leave both sites open for 20 minutes, then post | Both still update live and nobody is signed out |
| Play a video on the second site | Plays and seeks |
| API log after the restart | No warning that names `Authentication:ExerciseSites` |

Then check the End lock and the demo exercise. The first command must report `End locked` as PASS. Other lines may fail
for the second exercise if it does not use the demo content pack.

```powershell
pwsh scripts/uat/Test-DemoReady.ps1 -ExerciseId $SECONDID
```

```powershell
pwsh scripts/uat/Test-DemoReady.ps1
```

The restarts cleared engine state. Before the next rehearsal, follow the reset steps in
[`scripts/uat/README-seed.md`](../../../scripts/uat/README-seed.md).

## Roll back

| Problem | Do this |
|---|---|
| The demo site finds no exercise after step 6 | Check step 2 with its `curl` command first; storing the address fixes it at once. Otherwise run `gh variable delete VITE_SEND_SITE_ADDRESS --env uat --repo dynamisinc/pulse`, then the `gh workflow run` line in step 6, and ask people to reload: a page keeps sending its address until it is reloaded. The demo site then works as it does today, and the second site is refused by the browser |
| A site finds no exercise although its address is stored | Two exercises may hold the address; it then resolves to neither. Run the `SELECT` in step 2 with that address (once a base domain is set, also the check in the decision note). If it returns two rows, correct the wrong one in SQL. The app refuses to create such a pair, but an SQL edit can still make one |
| The demo site's calls or live feed are blocked after step 4 or 5 | Put the App Service list back: `az webapp cors add -g $RG -n $APP --allowed-origins "https://$DEMOSITE"`. Check that `az webapp cors show` says `supportCredentials: true`, or the live feed stays down; it is a tick box on the app's CORS page in the portal. Then set `Cors__AppOwned=false` (restarts the API). If step 8 is merged, set `appOwnsCors` back to `false` in `uat.bicepparam` too, or the next infra run brings the fault back. The second site stops working |
| The API must go back to a build from before this change | **First** put the App Service list back (row above). The old build cannot answer CORS for the live feed. Turn the site switch off as well; the second site stops working. Then redeploy by reverting the merge. The old build also lets a view-only session of one exercise join another's live feed, so do not leave it running with two exercises in use |
| Only the second site must come down (a wrong host name, or content shown too early) | `az staticwebapp hostname delete -g $RG -n $SWA --hostname $SITE`, then remove its DNS record. The demo site is not affected. The API still answers for that address, so also reset the exercise's sign-ins if they were shared. The app cannot change a host name: create a new exercise with the right one |
| The second exercise's links are wrong | Correct its entry in `Authentication__ExerciseSites` (restarts the API). To turn its links off, keep the id with nothing after it (`<id>=`). Make the same change to `exerciseSites` in `uat.bicepparam`. **Do not remove the entry:** its links would then open the demo site. Links are built when shown, so reload the roster. Links already sent do not change |
| The demo exercise's stored site address must go | This stops the second site too. Turn the site switch off first (first row), and wait until every open page has been reloaded: one that has not would find no exercise. Then `UPDATE Exercises SET BrandedDomain = NULL WHERE Id = '<demo exercise id>';` |

## Repeat for another exercise

Repeat steps 3, 4, 7, 8 and 9. In step 4, `Cors__AppOwned` is already set. The API allows the new site by itself within a
minute. What still needs a setting and a restart is its links and its End lock. An exercise keeps its host name for good,
so use a fresh name each time.

**Add to every list; never replace one**, or the earlier exercises lose their End lock, links or media. For a third:

- `Authentication__ExerciseSites=<second id>=https://<second site>,<third id>=https://<third site>`
- `Lifecycle__EndLockedExerciseIds=<demo id>,<second id>,<third id>`

Blob storage allows only five CORS rules, so let the infra run add later sites to the existing rule.
