// CorsTests.CorsWebApplicationFactory mutates the process-wide Authentication__FrontendBaseUrl
// environment variable to reach Program.cs's config read before builder.Build() executes (see the
// XML doc on that factory). Disabling cross-class test parallelization keeps that mutation from
// racing another test class's WebApplicationFactory<Program> host construction. One at a time is slow for
// a suite this size, so CI splits it over several jobs (scripts/ci/backend_shard.py) instead of running classes in
// parallel in one process.
[assembly: CollectionBehavior(DisableTestParallelization = true)]
