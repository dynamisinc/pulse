# Runbook: a web address for every exercise, by itself

**Issue:** #679. **Status:** on for UAT since 31 December 2026. Approved for production, at stage `prepare`, to go on with the update of 4 to 5 January 2027.
**Why this design:** [`EXERCISE-ADDRESS-HOSTING-OPTIONS.md`](EXERCISE-ADDRESS-HOSTING-OPTIONS.md)

When this is on, an exercise named "Harbor Flood 2027" opens at `https://harbor-flood-2027.<domain>` the moment it is
created. Nobody adds a DNS record, a certificate or a setting.

| | UAT | Production |
|---|---|---|
| Domain | `pulse-uat.cobrasoftware.com` | `pulse.cobrasoftware.com` |
| Site app | `app-pulse-sites-uat-dynamis` | `app-pulse-sites-prod-dynamis` |
| Added cost | About $1 a month (DNS zone and key vault) | The same |

**Addresses in use today do not move.** `pulse.`, `rehearsal.pulse.`, `rehearsal2.pulse.` and `pulse-uat.` each have a DNS
record of their own, and that wins over the new `*` record. They stay on the Static Web App with their own certificates.

## How it fits together

- `src/Pulse.SiteHost` serves the built site at every address, from the plan the API runs on. Deploy Frontend publishes to
  both places.
- One Let's Encrypt certificate covers `*.<domain>`. The workflow **Exercise Site Certificate** renews it when under 30 days
  are left and puts it in a key vault. App Service takes it from there within 24 hours.
- Let's Encrypt asks for a DNS answer at each renewal. Only the name `_acme-challenge.<domain>` is handed to Azure DNS, so
  the renewal account cannot touch any other record.
- `exerciseSitesStage` in the environment's `.bicepparam` file is the one switch: `off`, `prepare`, `serve`, `live`.

## Switch it on

**Order matters.** `live` before the addresses work would give new exercises links that open nothing. Do UAT first. Each
Deploy Infrastructure run can restart the API, which clears the live engine: **never during an exercise.**

You need Azure Cloud Shell (Bash) as an Owner of the subscription, admin rights on the GitHub repository, and someone who can
edit DNS at GoDaddy. Get the script with:

```bash
curl -sO https://raw.githubusercontent.com/dynamisinc/pulse/main/scripts/exercise-sites/setup.sh
```

For production, write `production <subscription id>` in place of `uat`.

| Step | Do | Then check |
|---|---|---|
| 1 | Make sure the environment meets the two conditions below | |
| 2 | Set `exerciseSitesStage = 'prepare'` by pull request, then run **Deploy Infrastructure** | Green |
| 3 | `bash setup.sh uat prepare`. If the shared site's address is stored on no exercise, it first gives one SQL statement to run, and stops | It prints the DNS records |
| 4 | Add those records at GoDaddy. Step 3 starts **Deploy Frontend** for UAT; for production, run it | Its last step, "Check that the exercise addresses have this build", ran and is green |
| 5 | `bash setup.sh uat certificate` | The workflow it starts is green and says a new certificate is stored |
| 6 | Set `exerciseSitesStage = 'serve'`, then run **Deploy Infrastructure** | `https://certificate-check.<domain>` opens with a valid certificate and says "Session unavailable" |
| 7 | `bash setup.sh uat finish` | |
| 8 | Run the SQL check below. It must return no rows | |
| 9 | Set `exerciseSitesStage = 'live'`, then run **Deploy Infrastructure** | `bash setup.sh uat check` is all OK (a `--` line means your account may not list the vault's certificates, which is fine) |
| 10 | Create an exercise, open its address, and use one of its join links | It opens that exercise |

**Conditions for step 1**

- `appOwnsCors = true`. Both environments have it. The API keeps allowing its own site when this goes on.
- The server and site builds include #679.
- The subscription has the key vault and DNS services turned on. The deployment account cannot do this itself, and production
  was set up before they were needed. Both must say `Registered`:

  ```bash
  for s in KeyVault Network; do az provider register --subscription <subscription id> --namespace Microsoft.$s --wait; az provider show --subscription <subscription id> --namespace Microsoft.$s --query "[namespace, registrationState]" -o tsv; done
  ```

**One restart fewer.** After UAT proved the stages, `serve` can be skipped: run the SQL check first, set `live` straight from
`prepare` once the certificate is stored, and do step 7 last. Until `https://certificate-check.<domain>` opens, nobody may create
an exercise there. If it does not open, set `prepare` again.

**SQL check for step 8.** A bare name and a full name that would become the same address take each other offline:

```sql
DECLARE @base nvarchar(253) = N'pulse-uat.cobrasoftware.com';   -- this environment's domain
SELECT a.Id, a.Hostname, b.Id, b.Hostname, b.BrandedDomain
FROM Exercises a JOIN Exercises b ON a.Id <> b.Id
WHERE a.Hostname NOT LIKE '%.%'
  AND a.Hostname + '.' + @base IN (b.Hostname, b.BrandedDomain);
```

**What changes for exercises that exist already.** One stored under a bare name (`demo-1a2b3c4d`) gets the address
`demo-1a2b3c4d.<domain>`, and its join links move there. Links already handed out for the shared site stop at the point the
shared site belongs to another exercise. Print its cards again.

## Keep it running

- **A failed Exercise Site Certificate run** is mailed by GitHub to whoever last changed its schedule. It starts failing when
  visitors get a certificate with under 14 days left, so there are two weeks to act. Run it by hand with **force** to get a new
  certificate. Let's Encrypt allows five a week for the same name.
- **GitHub pauses scheduled workflows** in a public repository after 60 days without a commit, and mails a warning first.
  Then nothing renews. `setup.sh ... check` shows a paused job as NO. Turn it on again under Actions.
- **Let's Encrypt is shortening certificates** to 64 days on 10 February 2027 and 45 days on 16 February 2028. Renewing at 30
  days left still works with both.
- **An address nobody has** shows "Session unavailable". It says nothing about which exercises exist.

## Switch it off

| Problem | Do this |
|---|---|
| New exercises should not get an address for now | Set the stage back to `serve` and run Deploy Infrastructure. Exercises that have only a bare name then have no address and no links |
| The site app is broken, but the main sites are fine | Deploy Frontend again from a good commit. The API and the addresses with their own DNS record are not affected |
| Take all of it down | Set the stage to `serve`, then delete the three kinds of DNS record at GoDaddy, set the repository variable `EXERCISE_SITE_ENVIRONMENTS` to `[]`, and remove `EXERCISE_SITES` from the GitHub environment. Setting the stage to `off` stops managing the Azure resources but does not delete them |

## What was tried, and what was not

On a private setup, 30 December 2026: the real API, SQL Server and site host behind a wildcard certificate that the renewal
script itself got from Let's Encrypt's test server. An exercise was created with only a name. Its address opened in Chromium
at once, its join link signed a player in with the live feed running, and an address nobody has showed no exercise. Renewal was
run with no certificate, a fresh one, one with 20 days left, and an unreachable vault.

On UAT, 31 December 2026: all ten steps, except using a join link on UAT itself. Steps 1 to 6 worked first time. The certificate came from Let's Encrypt itself, and an address nobody
has opened with it and showed "Session unavailable".

**Not tried yet:** App Service taking a *renewed* certificate by itself (the first renewal is due about 1 March 2027), and
production.
