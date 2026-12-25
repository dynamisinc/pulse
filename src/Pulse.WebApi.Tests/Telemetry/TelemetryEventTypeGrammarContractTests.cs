namespace Pulse.WebApi.Tests.Telemetry;

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using FluentAssertions;
using Pulse.WebApi.Telemetry;
using Xunit;

/// <summary>
/// Press-room story 12 (#748), cold review S-b: <c>POST /api/telemetry</c> refuses any <c>eventType</c> outside the strict
/// ASCII grammar (<see cref="ServerOwnedTelemetryEventTypes.EventTypePattern"/>) with a 400. This pins the grammar against
/// every event type the client side declares, read from the source files themselves: each frozen wire contract under
/// <c>src/frontend/src/features/*/contract/*.json</c> (every <c>eventType</c> value and every <c>telemetryEventTypes</c>
/// entry) and <c>KNOWN_TELEMETRY_EVENT_TYPES</c> in <c>src/frontend/src/core/telemetry/schema.ts</c>. A future client type
/// that breaks the grammar fails CI here instead of being silently refused at ingress. Model-only: runs on every machine.
/// </summary>
public sealed class TelemetryEventTypeGrammarContractTests
{
    /// <summary>The contracts known to declare event types today; each must still yield some (a rename must not pass silently).</summary>
    private static readonly string[] ContractsThatDeclareEventTypes =
    [
        "channels/contract/wireContract.json",
        "press/contract/pressWireContract.json",
        "portal/contract/portalWireContract.json",
    ];

    [Fact]
    public void EveryEventTypeInEveryFrontendWireContract_FitsTheGrammar()
    {
        var featuresRoot = Path.Combine(FindRepositoryRoot(), "src", "frontend", "src", "features");
        var contracts = Directory.GetFiles(featuresRoot, "*.json", SearchOption.AllDirectories)
            .Where(path => string.Equals(Path.GetFileName(Path.GetDirectoryName(path)), "contract", StringComparison.Ordinal))
            .ToList();
        contracts.Should().NotBeEmpty("the frozen wire contracts live under features/*/contract");

        var declared = contracts.ToDictionary(
            path => Path.GetRelativePath(featuresRoot, path).Replace('\\', '/'),
            path => EventTypesIn(JsonNode.Parse(File.ReadAllText(path))).ToList(),
            StringComparer.Ordinal);

        foreach (var contract in ContractsThatDeclareEventTypes)
        {
            declared.Should().ContainKey(contract);
            declared[contract].Should().NotBeEmpty($"{contract} declares telemetry event types; the walk must find them");
        }

        var malformed = declared
            .SelectMany(pair => pair.Value.Select(eventType => (Contract: pair.Key, EventType: eventType)))
            .Where(entry => !ServerOwnedTelemetryEventTypes.IsWellFormed(entry.EventType))
            .Select(entry => $"{entry.Contract}: '{entry.EventType}'")
            .ToList();
        malformed.Should().BeEmpty(
            $"every event type a wire contract declares must fit {ServerOwnedTelemetryEventTypes.EventTypePattern}, "
            + "or POST /api/telemetry refuses it with a 400");
    }

    [Fact]
    public void EveryKnownTelemetryEventType_InSchemaTs_FitsTheGrammar()
    {
        var schema = File.ReadAllText(Path.Combine(FindRepositoryRoot(), "src", "frontend", "src", "core", "telemetry", "schema.ts"));
        var block = Regex.Match(
            schema,
            @"export\s+const\s+KNOWN_TELEMETRY_EVENT_TYPES\s*=\s*\[(?<body>.*?)\]\s*as\s+const",
            RegexOptions.Singleline | RegexOptions.CultureInvariant,
            TimeSpan.FromSeconds(5));
        block.Success.Should().BeTrue("schema.ts declares `export const KNOWN_TELEMETRY_EVENT_TYPES = [ ... ] as const`");

        // Line comments inside the array (the FC-6b group headers) are not entries.
        var body = Regex.Replace(block.Groups["body"].Value, @"//[^\n]*", string.Empty, RegexOptions.None, TimeSpan.FromSeconds(5));
        var known = Regex.Matches(body, @"'(?<type>[^']*)'|""(?<type>[^""]*)""", RegexOptions.None, TimeSpan.FromSeconds(5))
            .Select(match => match.Groups["type"].Value)
            .ToList();
        known.Should().HaveCountGreaterThan(30, "the whole known vocabulary was read, not a fragment of it");
        known.Should().Contain(["article_view", "press_crosspost_outcome"]);

        known.Where(eventType => !ServerOwnedTelemetryEventTypes.IsWellFormed(eventType)).Should().BeEmpty(
            $"every KNOWN_TELEMETRY_EVENT_TYPES entry must fit {ServerOwnedTelemetryEventTypes.EventTypePattern}");
    }

    [Fact]
    public void EveryServerOwnedEventType_FitsTheGrammar()
    {
        ServerOwnedTelemetryEventTypes.All.Where(eventType => !ServerOwnedTelemetryEventTypes.IsWellFormed(eventType))
            .Should().BeEmpty("the server's own types obey the same grammar");
    }

    /// <summary>Every <c>eventType</c> string value and every <c>telemetryEventTypes</c> entry, anywhere in the document.</summary>
    private static IEnumerable<string> EventTypesIn(JsonNode? node)
    {
        switch (node)
        {
            case JsonObject obj:
                foreach (var (name, value) in obj)
                {
                    if (name == "eventType" && value is JsonValue single && single.TryGetValue<string>(out var eventType))
                    {
                        yield return eventType;
                    }
                    else if (name == "telemetryEventTypes" && value is JsonArray list)
                    {
                        foreach (var entry in list)
                        {
                            if (entry is JsonValue item && item.TryGetValue<string>(out var listed))
                            {
                                yield return listed;
                            }
                        }
                    }
                    else
                    {
                        foreach (var nested in EventTypesIn(value))
                        {
                            yield return nested;
                        }
                    }
                }

                break;
            case JsonArray array:
                foreach (var nested in array.SelectMany(EventTypesIn))
                {
                    yield return nested;
                }

                break;
        }
    }

    private static string FindRepositoryRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null && !File.Exists(Path.Combine(directory.FullName, "pulse.slnx")))
        {
            directory = directory.Parent;
        }

        return directory?.FullName ?? throw new InvalidOperationException("Could not locate the repository root (pulse.slnx).");
    }
}
