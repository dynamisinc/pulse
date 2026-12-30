# Exercise address hosting: decision note

**Issues:** #322 (the site address picks the exercise), #938 (a second exercise on its own UAT address); longer term #679
**Status:** **DECIDED by Tom, week of 21 Dec 2026.** The site and CORS changes are behind switches that are off. The API
reads a named site as soon as it is deployed. Nothing in Azure was changed.
**Runbook:** [`SECOND-EXERCISE-ADDRESS-RUNBOOK.md`](SECOND-EXERCISE-ADDRESS-RUNBOOK.md)

## Decision

**Every exercise gets its own site address. All sites share one API address, and the site tells the API which site it
is.** Exercise addresses are `<slug>.pulse.cobrasoftware.com` (Tom). UAT's first exercise keeps
`pulse-uat.cobrasoftware.com`. This replaces the recommendation this note first made (option (a), an API host name per exercise).

**Why.** The API host name was only ever a way to carry one fact: which site the person opened. The site can say that
itself. The result is the same isolation with less to run:

| | Option (a), first recommended | Decided |
|---|---|---|
| DNS records per exercise | Site CNAME, API CNAME, API `asuid` TXT | **Site CNAME only** |
| Certificates per exercise | Site and API | **Site only** |
| Site-to-API mapping in the site build | Yes, changed for each exercise | **None** |
| API CORS change per exercise | Yes | **None**: a stored site address is allowed within a minute |
| Old API address | Kept beside the new ones | **It is the only one, unchanged** |
| Added cost | $0 for two sites, $9 a month from the third | The same (the Static Web App's domain limit) |

## How it works

1. **The site names itself.** Every API call carries `X-Pulse-Site` with the host name in the address bar, never an
   exercise id. A browser cannot set a header on a WebSocket, so the live feed carries `?pulse_site=` instead, which the
   API reads under `/hubs` only.
2. **The API resolves that name** with the same lookup it uses for `Host`, before sign-in is checked. A name that is
   empty, malformed, repeated or unknown resolves to **no** exercise. It never falls back to `Host`, which on the shared
   address would show the demo exercise.
3. **No name means `Host`, as before.** Scripts, health checks, the load test and pages that were already open keep
   working.
4. **A session reads and writes only on its own exercise's site.** A participant session is refused (403) anywhere else, as before.
   When the site is named, so is a view-only session. Staff sessions carry their own exercise and work on any site, as
   before; that is what makes the exercise switcher work. Renewing a
   token and using a password-reset link are not tied to a site; both act only on the session or account they belong to.
5. **CORS follows the stored addresses.** The API allows an `https` site whose host name is stored on an exercise, and
   only when the page names that same site. An old or wrongly built page at a second address is therefore refused by the
   browser, not shown the demo exercise. The addresses are read in one query about once a minute, however many calls arrive.

## Security

**Naming the site proves nothing, and neither did `Host`.** Both are chosen by the client: anyone could already call
another exercise's bound address. The session check keeps exercises apart, and it stays. `X-Forwarded-Host` is still
ignored.

**One thing does widen.** `Host` reached only addresses bound to the App Service. A named site reaches **every** exercise
with a stored address, from the moment it is created, even while it is in build. A caller with no session who knows or
guesses the address can read its id, name, time zone and status, and can try to sign in. Trying uses the same per-IP
limits, but enough wrong tries can lock that exercise's view-only code for a while. No content is readable. This would be
true of any exercise with a public address; it now starts earlier.

Three things needed work for this to be safe:

- **Two exercises must not claim one address.** An address that matches two resolves to neither. The database checked
  each of the two address columns alone, so an admin of any customer could have typed the demo site's address into a new
  exercise and taken it offline. Creating an exercise now refuses an address that any exercise already answers to.

- **The session check must cover every session on the live feed.** It did not. A view-only session was checked nowhere,
  so it could join another exercise's live feed by using that exercise's address. That gap was there before, and one
  shared API address would have made it easier to use. The live feed now refuses it with or without a named site.
- **Caches must know that the answer depends on the site.** Two sites now read the same API URL, and browsers can share
  a cache between sibling sites. Every scoped answer now carries `Vary: X-Pulse-Site`.

**Credentials in CORS.** The live-feed client asks for credentialed requests, so the API must allow them. The API has no
cookies, so an allowed site gets nobody's session from it. An org admin chooses a new exercise's host name, and so can add
an allowed site. #679 should limit those names to the base domain.

## What is still set by hand for each exercise

| Item | Why | What would remove it |
|---|---|---|
| Site CNAME and binding | Static Web App | #679 |
| Join-link address (`Authentication__ExerciseSites`, restart) | Links were built from settings | **Done (#679):** with `ExerciseAddresses:BaseDomain` set, links use the exercise's own address. The list still wins where it names an exercise |
| End lock (restart) | Demo protection (#941) | Not wanted |
| Media access on blob storage | Storage has its own CORS list | One rule for `https://*.pulse.cobrasoftware.com`; storage accepts a wildcard subdomain [13] |

## Towards an address per exercise by name (#679)

The goal is `<slug>.pulse.cobrasoftware.com` for every exercise, with no manual step. #679 keeps its decisions: slug
addresses, a rename keeps the old address as an alias, 90-day quarantine. Nothing built here has to be undone for it.

**Already fits.** The site sends the full host name it was opened at, so a new slug needs no site build and no setting in
the site. The API's CORS check uses the same rule as resolution, so a new exercise needs no API deploy.

**Stored names.** An exercise created without a host name is stored with a bare label (its slug plus 8 characters). That
did not resolve as an address. `ExerciseAddresses:BaseDomain` closes the gap: with it set to `pulse.cobrasoftware.com`,
`<label>.pulse.cobrasoftware.com` finds the exercise stored under `<label>`. It is a setting for each environment, **off by
default**, and needs no migration. The alternative, storing the full name, would write the environment's domain into every
row and break them all if it changed.

- Exactly one label, under exactly that domain. `pulse.cobrasoftware.com` itself is no exercise unless one is given that
  full name. Sibling products (`cloud.`, `cadence.`) are not under it, so they never match.
- Full stored names still work beside it. If a label and a full name claim the same address, it resolves to neither.
- **Check before turning it on for an environment.** While it is off, nothing stops someone creating an exercise with the
  bare label of an address already stored in full. Turning it on would then take that site offline. Run this first:

```sql
-- Must return no rows: a bare label and a full name that would become the same address.
DECLARE @base nvarchar(253) = N'pulse.cobrasoftware.com';   -- the value you are about to set
SELECT a.Id, a.Hostname, b.Id, b.Hostname, b.BrandedDomain
FROM Exercises a JOIN Exercises b ON a.Id <> b.Id
WHERE a.Hostname NOT LIKE '%.%'
  AND a.Hostname + '.' + @base IN (b.Hostname, b.BrandedDomain);
```

**Built for #679 (30 Dec 2026), in effect once the base domain is set:**

- A new exercise gets the plain slug of its name (`flood-2027`). The random ending is added only when that slug is reserved,
  taken or under three characters. This makes an address easier to guess; what a guess reveals is in Security, above.
- An org admin can choose only a single name under the base domain. Reserved names (`www`, `api`, `sso`, `staff` and others
  in `ExerciseBaseDomain`), `xn--` names and other domains are refused.
- Join links, QR cards, link emails and participant password resets use the exercise's own address with no setting.
- An exercise with no address, where the shared site belongs to another exercise, has no join links. Before, it handed out
  links that failed.
- The console shows each exercise's address as a link, and a new address may call the API at once.

**Left for #679:** a database rule for the address check (today it is a check before the insert), changing
an address, aliases and quarantine.

**What the shared API address changes: only the site needs a wildcard address and certificate.** The API, the live feed and
the client-IP limits stay as they are, which removes most of the work and risk that Front Door had below.

| Hosting for the site alone | Wildcard address | Certificate | Limit | Added cost per month |
|---|---|---|---|---|
| **Static Web Apps, as now** | The docs describe none; each address is added by hand or script | Free, automatic, one per address [6] | Free 2 per app; Standard 5 or 6 (Microsoft's pages disagree) [8] | $0, or $9 on Standard |
| **App Service serving the site's files** | Supported [5] | The free one does not cover wildcards [5]. Needs a bought certificate, or a renewal job | 500 per app [14] | $0 on the plan already running, plus the certificate |
| **Front Door in front of the site** | Supported [7] | Managed wildcard certificates need a manual DNS step at each renewal. One kept in Key Vault is picked up within 72 hours of renewal [7] | 100 per profile (Standard) [14] | About $44 plus usage |

Static Web Apps is enough for about five exercises and then stops, so it does not reach the goal. Tom decided on 29 Oct to
choose at build. On today's facts App Service looks the better fit: it adds no new service. **It is built and switched off
(30 Dec 2026):** the site host, the infrastructure and the renewal job are in
[`EXERCISE-SITES-RUNBOOK.md`](EXERCISE-SITES-RUNBOOK.md). Switching it on needs the owner's yes, per environment.

**One wildcard cannot serve two environments.** `*.pulse.cobrasoftware.com` points at one place, and a wildcard certificate
covers one level only. If UAT and a later production both need slug addresses, one of them needs its own base domain, for
example `<slug>.pulse-uat.cobrasoftware.com` for UAT. The second UAT exercise will sit under `pulse.cobrasoftware.com` for
now. That works, because a DNS record for one name wins over a wildcard, but the name must be released before production
uses it.

## Later: one address per customer

Today one address belongs to one exercise. An address that belongs to a customer and moves between that customer's
exercises would need:

- a stored link from address to current exercise, apart from the exercise row, with a history of who moved it and when;
- a rule for people signed in when it moves (their session is refused at once, which is safe but abrupt) and for links
  and QR cards already sent;
- live-feed connections closed at the move, because a connection keeps the exercise it joined with.

The site would not change: it already sends an address, not an exercise.

---

# The options first compared (23 Dec 2026)

Kept as the record behind the decision, and for #679. (b) and (c) are not planned before the demo. Microsoft docs, the
public Azure price list and UAT (read-only) were checked on 23 Dec.

**The problem.** The API picked the exercise from the request's `Host` header only. The UAT site calls the API at the App
Service's own address, whichever site address the person opened, so every call resolved to the one exercise bound to it.

## Comparison

| | (a) API host name per exercise | (b) Static Web App linked backend | (c) Azure Front Door |
|---|---|---|---|
| **Live feed (SignalR)** | Works; WebSockets are already on | **Not supported**: HTTP only, `/api` paths only, 45 s limit [1] | Works with no extra setup; 5 min idle limit, and connections can drop when an edge node retires [2] |
| **How the API sees the host** | The browser calls that host directly, so `Host` is right | Not documented; would need a forwarded header (see Security) | Front Door passes the original `Host` when "origin host header" is blank [3] |
| **Header trust change** | None | Yes, and it conflicts with the fallback | None for the host; the client-IP setting must change |
| **Old API address as fallback** | Keeps working, no action | Blocked by default on linking; can be reopened [4] | Keeps working unless the App Service is locked to Front Door |
| **API CORS** | Add each site address | Not needed for `/api`; still needed for the live feed | Not needed (site and API share an address) |
| **Cookies** | None in use (bearer tokens) | Same | Same |
| **CSP** | No change | No change | No change; could be tightened later |
| **DNS per exercise** | Site CNAME, API CNAME, API `asuid` TXT | Site CNAME (plus API names for the live feed) | Site CNAME, `_dnsauth` TXT, and `asuid` TXT for the App Service |
| **Certificates** | Free and auto-renewed for both names [5][6] | Free and auto-renewed [6] | Auto-renewed for a named subdomain; a wildcard is not auto-rotated [7] |
| **Added cost per month** | **$0** for two sites, $9 from the third | **$9** | **About $44** plus usage |
| **Effort** | Small | Medium, and the live feed still needs (a) | Large |
| **Demo risk** | Low | High | Medium to high |
| **Rollback** | Rebuild the site with today's setting; remove the binding | Unlink **and** delete the sign-in provider it creates | Point DNS back at the Static Web App and wait for it to spread |

## Cost

US dollars, list price, from the [Azure retail price API](https://prices.azure.com/api/retail/prices) for Central US
(Static Web Apps) and Zone 1 (Front Door).

| Item | Price | Applies to |
|---|---|---|
| App Service B1 Linux, already running | $0.018/hour, about $13/month | All (no change) |
| Custom host name, SNI binding, managed certificate | $0 on Basic [5] | (a), (c) |
| Static Web Apps Free: **2 custom domains per app** [8] | $0 | (a). One is used today, so one is left |
| Static Web Apps Standard | $9/month, 100 GB included, then $0.20/GB | (b); (c); (a) from the third site |
| Front Door Standard | $35/month base | (c) |
| Front Door usage | $0.009 per 10,000 requests; $0.0825/GB to clients; $0.02/GB to the origin | (c) |
| Front Door Premium | $330/month base | Not needed |

(c) is $35 + $9 because Microsoft's Static Web Apps with Front Door setup requires the Standard plan [9]. Microsoft's
pages disagree on Standard's custom-domain limit (5 on the plans page, 6 on the quotas page). Plan for 5.

## Security of the compared options

`X-Forwarded-Host` is ignored on purpose (`PulseForwardedHeadersExtensions.cs`). What each option would have needed:

- **(a) Nothing.** App Service only routes host names that are bound to the app. A client that sends another bound name
  is simply visiting that exercise's address. A participant session used on the wrong address is still refused (403).
- **(b) A reviewed exception, on weak ground.** Microsoft does not document which header carries the original host to a
  linked App Service. The API would have to honour one, and only from the Static Web App. The proof that a call came
  from there is the sign-in provider that linking adds. The live feed and the old API address both need direct access,
  which means removing that provider. The proof goes with it, and a forwarded host could then be forged.
- **(c) Nothing for the host, if it is preserved.** Leave the origin host header blank and bind the same names to the
  App Service. The alternative is to trust `X-Forwarded-Host` after checking `X-Azure-FDID` and restricting the origin
  to Front Door [10]. That needs a security review and closes the old API address, so do not take it before 12 Jan.

**Client IP under (b) and (c).** The per-IP sign-in limits read `X-Forwarded-For` with `ForwardLimit` 1. Behind Front
Door the last hop is Front Door, so many people would share a few limit buckets. (b) probably has the same problem;
Microsoft does not document it. This would hurt a 100-person
sign-in. Front Door needs its address ranges trusted and the hop count raised, then a test
([`OPERATE.md`, trusted proxy](../../OPERATE.md#trusted-proxy-forwarded-headers-480)). (a) adds no hop.

## Option notes

### (a) API host name per exercise

Not chosen; see the decision above. It worked without any new way to name an exercise, but each exercise needed a second
host name, two more DNS records, a certificate and an entry in a mapping inside the site build.

### (b) Static Web App linked backend

This is #322's written plan. The live feed fails on three counts: no WebSockets, the hub is at `/hubs/exercise` (outside
`/api`), and a 45-second limit rules out normal long polling. The feed would have to call the App Service directly, and
participants join the feed by host name, so it needs per-exercise API names anyway. That is (a), plus $9 a month and a
second path to test. Linking also blocks the App Service's own address by default, which breaks the UAT scripts and
the deploy health checks until the sign-in provider is removed. Unlinking does not remove it [4].

### (c) Azure Front Door

One address serves the site and the API, and it suits #679's automatic addresses. Before the demo it is the largest
change: a new service in front of everything, two origins and route rules, the client-IP change above, and up to 15
minutes for each configuration change to spread, longer for certificates [12]. The App Service's free certificate cannot
be used for a name whose DNS points at Front Door [3]. The origin connection should be able to use the App Service's own
name and certificate, but the docs do not settle this, so test it first. For #679, a wildcard certificate needs a
renewal owner under any option.

## Built before the decision (pull request 1011)

Needed under every option, and still used:

- **Participant links.** `Authentication__ExerciseSites` lists exercises with their own site. Join links, QR cards, link
  emails and password-reset links use it. A bad address for a listed exercise means no links, not links to the wrong
  site. A mistyped exercise id does leave it on the shared site, so the runbook checks a real link.
- **Infra parameter for that setting** (`exerciseSites`), because an infra run replaces the whole settings list.
- **Media access** (`additionalSiteOrigins`), because blob storage allows cross-origin reads from one site address.

## Sources

1. [API support in Static Web Apps, constraints](https://learn.microsoft.com/en-us/azure/static-web-apps/apis-overview)
2. [WebSocket in Front Door](https://learn.microsoft.com/en-us/azure/frontdoor/standard-premium/websocket)
3. [Host name preservation](https://learn.microsoft.com/en-us/azure/architecture/best-practices/host-name-preservation) and [Front Door origins](https://learn.microsoft.com/en-us/azure/frontdoor/origin)
4. [Static Web Apps with App Service](https://learn.microsoft.com/en-us/azure/static-web-apps/apis-app-service)
5. [App Service certificates](https://learn.microsoft.com/en-us/azure/app-service/configure-ssl-certificate) and [custom domains](https://learn.microsoft.com/en-us/azure/app-service/app-service-web-tutorial-custom-domain)
6. [Static Web Apps custom domains](https://learn.microsoft.com/en-us/azure/static-web-apps/custom-domain)
7. [Front Door domains](https://learn.microsoft.com/en-us/azure/frontdoor/domain) and [wildcard domains](https://learn.microsoft.com/en-us/azure/frontdoor/front-door-wildcard-domain)
8. Static Web Apps [plans](https://learn.microsoft.com/en-us/azure/static-web-apps/plans) and [quotas](https://learn.microsoft.com/en-us/azure/static-web-apps/quotas)
9. [Static Web Apps with Front Door](https://learn.microsoft.com/en-us/azure/static-web-apps/front-door-manual); [Front Door pricing](https://azure.microsoft.com/en-us/pricing/details/frontdoor/)
10. [Secure the origin behind Front Door](https://learn.microsoft.com/en-us/azure/frontdoor/origin-security)
11. [App Service CORS](https://learn.microsoft.com/en-us/azure/app-service/app-service-web-tutorial-rest-api)
12. [Front Door FAQ](https://learn.microsoft.com/en-us/azure/frontdoor/front-door-faq)
13. [CORS for Azure Storage](https://learn.microsoft.com/en-us/rest/api/storageservices/cross-origin-resource-sharing--cors--support-for-the-azure-storage-services) (checked 24 Dec 2026)
14. [Azure subscription and service limits](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/azure-subscription-service-limits) (checked 24 Dec 2026)
