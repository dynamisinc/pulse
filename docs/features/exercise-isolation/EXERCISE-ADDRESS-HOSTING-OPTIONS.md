# Exercise address hosting: decision note

**Issues:** #322 (the site address picks the exercise), #938 (a second exercise on its own UAT address); longer term #679
**Status:** DRAFT for Tom's decision, week of 28 Dec 2026. **Nothing is decided and nothing in Azure was changed.**
**Checked:** Microsoft docs, the public Azure price list and UAT (read-only), 23 Dec 2026
**Runbook:** [`SECOND-EXERCISE-ADDRESS-RUNBOOK.md`](SECOND-EXERCISE-ADDRESS-RUNBOOK.md)

## Recommendation

**Choose (a): a custom API host name per exercise on the existing App Service.** It adds no monthly cost for two sites,
keeps WebSockets, needs no change to which headers the API trusts, and leaves the old API address working throughout.
UAT already does it: `pulse-loadtest-api.cobrasoftware.com` is bound with its own certificate and resolves to its own
exercise, while the App Service's own address still resolves to the demo exercise.

Do not choose (b): it cannot carry the live feed. Keep (c), Azure Front Door, for #679, when exercises need automatic
addresses. Option (a) does not block it, because Front Door can later sit in front of the same App Service.

## The problem

The API picks the exercise from the request's `Host` header. The UAT site calls the API at the App Service's own
address, whichever site address the person opened. So every call resolves to the one exercise bound to that address.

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

## Security: which host may the API trust?

`X-Forwarded-Host` is ignored on purpose (`PulseForwardedHeadersExtensions.cs`). If the API believed it, any client
could name another exercise (COR-001). **This change set does not touch that.** What each option would need:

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

Still to build once chosen:

1. **Site to API mapping.** One site build serves every address, so the site must pick the API host from the address it
   was opened at, for both the REST calls (`api.ts`) and the live feed (`connection.ts`). A site address missing from
   the mapping must stop with an error. If it fell back to the default API, a second site would show the demo exercise.
2. **CORS in both places.** UAT has App Service CORS and the API's own policy. Microsoft says the App Service one wins
   and the other then has no effect [11]. Both read one address today (`webapp.bicep`, `Program.cs`).
3. **Infra.** A list of site addresses instead of one, so an infra run does not reset the CORS list.

Watch for:

- The site and API are sibling names, not one origin. That meets "the address picks the exercise", but not the literal
  "same-origin" title of #322.
- The API name's CNAME must point straight at the App Service. An intermediate CNAME blocks certificate issue and
  renewal [5]. If DNS moves to Cloudflare, use "DNS only", not its proxy.
- The load-test host name was bound after the last infra run (6 Nov), so nobody has yet seen a binding survive one.
  Check the binding after the next run.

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

## What was built now

Every option gives the second exercise a different **site** address, and three things assumed there is only one:

- **Participant links.** Join links, QR cards, link emails and password-reset links were all built from
  `Authentication__FrontendBaseUrl`. The second exercise's links would have opened the demo exercise's site.
  `Authentication__ExerciseSites` now lists exercises with their own site. Empty by default, so nothing changes. Staff
  links keep the shared address. A bad address for a listed exercise means no links, not links to the wrong site. A
  mistyped exercise id does leave it on the shared site, so the runbook checks a real link.
- **Infra parameter for that setting** (`exerciseSites`), because an infra run replaces the whole settings list.
- **Media access** (`additionalSiteOrigins`), because blob storage allows cross-origin reads from one site address.

Checked and **not** built, because it is not common to all three:

| Candidate | Finding |
|---|---|
| `VITE_API_URL`, `api.ts`, live-feed URL | One build-time address. (a) needs a mapping, (b) needs one for the live feed only, (c) needs none: setting it to `/api` already works for both |
| API CORS list | (a), and (b)'s live feed. (c) does not need it |
| Absolute URLs in the site | None found in participant links. What #715 has left is its tripwire tests, which no option depends on |
| Forwarded headers | Different for each option, and security-reviewed |

## Before the demo

- Keep the demo exercise's stored host name as it is, and add its new address **beside** it. The API accepts two names
  per exercise (`Hostname` and `BrandedDomain`), so the old API address keeps working until 12 Jan. No screen or API
  sets the second name yet, so the runbook uses one SQL statement.
- Under any option, rebuilding the site with the old API address makes **every** site address show the demo exercise.
  It is a safe fallback for the demo exercise only.

## Questions for Tom

1. **Hosting:** (a), (b) or (c)? Recommended: (a).
2. **Domain names:** which site address for the second exercise and, under (a), which API addresses for both exercises?
   Suggested pattern: `<name>.cobrasoftware.com` with `<name>-api.cobrasoftware.com`.
3. **DNS owner:** `cobrasoftware.com` is on GoDaddy's name servers. Who adds the records, and by when? Does DNS stay
   there until after 12 Jan? Recommended: yes, move nothing before the demo.
4. **Cost:** (a) is $0 for two sites and $9/month from the third. Is that approved, or about $44/month plus usage if (c)?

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
