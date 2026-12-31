using Pulse.SiteHost;

// Serves the built single-page site at every exercise address (#679). See README.md for why this is not the API.
var builder = WebApplication.CreateSlimBuilder(args);
builder.WebHost.ConfigureKestrel(options => options.AddServerHeader = false);

var app = builder.Build();

// Loaded before the first request: a missing or unsupported site stops the process, and the deployment's check fails.
var site = StaticSite.Load(Path.Combine(app.Environment.ContentRootPath, "wwwroot"));
app.Run(site.ServeAsync);

app.Run();
