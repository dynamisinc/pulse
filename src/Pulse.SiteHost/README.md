# Pulse.SiteHost

Serves the built frontend at every exercise address, `<name>.<base domain>` (#679). Azure Static Web Apps cannot answer a
wildcard address, so exercise addresses are served from here. The first addresses stay on the Static Web App: a full DNS
record wins over a wildcard.

- **It is only a file server.** No database, no secrets, no settings. The page names its own address on every API call and
  the API decides which exercise that is (#322).
- **It is not part of the API** on purpose. The API keeps the live engine in memory, so publishing a new site must not
  restart it. Both run on the same App Service plan, at no added cost.
- **Same rules as the Static Web App.** Both read `src/frontend/public/staticwebapp.config.json`. This host refuses to
  start on a setting it does not know, and `Pulse.SiteHost.Tests` runs the real file, so add support here when that file
  uses something new.

Run it locally:

```bash
npm --prefix src/frontend run build
dotnet publish src/Pulse.SiteHost -c Release -o /tmp/site-host && cp -r src/frontend/dist /tmp/site-host/wwwroot
(cd /tmp/site-host && dotnet Pulse.SiteHost.dll --urls http://localhost:5200)
```

How it is hosted and switched on: [`EXERCISE-SITES-RUNBOOK.md`](../../docs/features/exercise-isolation/EXERCISE-SITES-RUNBOOK.md).
