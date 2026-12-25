namespace Pulse.WebApi.Tests.Features.Press.Conformance;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text.Json.Serialization;
using System.Threading;
using FluentAssertions;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Routing;

/// <summary>
/// Press-room story 15 (#751): the guard that keeps the standing suites complete. Every mapped <c>/api/press/*</c> and
/// <c>/api/channels/press/*</c> endpoint of the REAL host must be in <see cref="PressRouteRegistry"/> (so the isolation, authorization and leak suites
/// iterate it), every registry entry must still be mapped, and no press route may accept an exercise id in its path,
/// query or body (COR-001: the scope is the session's alone). No database is touched.
/// </summary>
public sealed class PressRouteRegistryGuardTests
{
    [Fact]
    public void EveryMappedPressRoute_IsInTheRegistry_AndEveryRegistryRouteIsMapped()
    {
        using var host = new PressConformanceHost();
        var mapped = host.RouteEndpoints().SelectMany(KeysOf).Distinct(StringComparer.Ordinal).ToList();
        var registered = PressRouteRegistry.Routes.Select(r => r.Key).ToList();

        registered.Should().OnlyHaveUniqueItems("one line per route");
        mapped.Where(UnderAPrefix)
            .Where(key => !registered.Contains(key))
            .Should().BeEmpty(
                "every /api/press/* and /api/channels/press/* route must be registered in PressRouteRegistry.Routes (one line) so the isolation, "
                + "authorization and leak suites cover it");
        registered.Where(key => !mapped.Contains(key)).Should().BeEmpty("a registry line for a route that is not mapped is stale");
    }

    [Fact]
    public void NoPressRoute_TakesAnExerciseId_InItsPathQueryOrBody()
    {
        using var host = new PressConformanceHost();
        // Every endpoint under the press prefixes plus every registered one (the link card), registered or not.
        var registered = PressRouteRegistry.Routes.Select(r => r.Key).ToHashSet(StringComparer.Ordinal);
        var endpoints = host.RouteEndpoints()
            .Where(e => KeysOf(e).Any(key => registered.Contains(key) || UnderAPrefix(key)))
            .ToList();
        endpoints.Should().NotBeEmpty();

        foreach (var endpoint in endpoints)
        {
            var name = endpoint.RoutePattern.RawText;
            endpoint.RoutePattern.Parameters.Select(p => p.Name).Should().NotContain(
                p => p.Contains("exercise", StringComparison.OrdinalIgnoreCase), "{0}: no exercise id in any URL (COR-001)", name);

            var handler = endpoint.Metadata.GetMetadata<MethodInfo>();
            handler.Should().NotBeNull("{0} is a minimal-API endpoint whose handler can be inspected", name);
            foreach (var parameter in handler!.GetParameters().Where(p => !IsService(p)))
            {
                parameter.Name.Should().NotContainEquivalentOf("exercise", "{0}: no exercise id in a query or route parameter", name);

                // Gate-2 W6: the BOUND name, which [FromQuery(Name = "exerciseId")] (or route/header) sets apart from the
                // CLR name. A raw HttpContext.Request.Query read inside a handler is beyond reflection: that is this
                // guard's limit, and the isolation suite's hostile ?exerciseId= probe is its behavioral backstop.
                BoundNamesOf(parameter).Should().NotContain(
                    bound => bound.Contains("exercise", StringComparison.OrdinalIgnoreCase),
                    "{0}: no parameter may bind an exercise id from the query, route or a header", name);
                ExerciseMembersOf(parameter.ParameterType, depth: 0).Should().BeEmpty(
                    "{0}: no request body type may carry an exercise id (a client exerciseId is the COR-001 leak vector)", name);
            }
        }
    }

    [Fact]
    public void NoParticipantPressRoute_RetractsCorrectsOrSilentlyRewrites()
    {
        // Q6: retract (and the correction / silent-rewrite revision kinds) are the staff F07 levers. The guard above makes
        // the registry the mapped set, so this pins that no press route is one of them.
        PressRouteRegistry.Routes.Select(r => r.Pattern).Should().NotContain(
            p => p.Contains("retract", StringComparison.OrdinalIgnoreCase)
                || p.Contains("correct", StringComparison.OrdinalIgnoreCase)
                || p.Contains("silent", StringComparison.OrdinalIgnoreCase)
                || p.Contains("restore", StringComparison.OrdinalIgnoreCase));
    }

    internal static IEnumerable<string> KeysOf(RouteEndpoint endpoint)
    {
        ArgumentNullException.ThrowIfNull(endpoint);
        // A group-mapped root (MapGroup("/x").MapGet("")) keeps a trailing slash in RawText; the key drops it.
        var path = $"/{endpoint.RoutePattern.RawText!.Trim('/')}";
        var methods = endpoint.Metadata.GetMetadata<IHttpMethodMetadata>()?.HttpMethods ?? [];
        if (methods.Count == 0)
        {
            // Gate-2 W6: a verb-less Map() answers every method; it gets an ANY key so the guard still sees it.
            yield return $"ANY {path}";
            yield break;
        }

        foreach (var method in methods)
        {
            yield return $"{method} {path}";
        }
    }

    /// <summary>A DI-resolved handler parameter (an interface, a <c>[FromServices]</c>, the request): not client input.</summary>
    private static bool IsService(ParameterInfo parameter) =>
        parameter.ParameterType.IsInterface
        || parameter.GetCustomAttribute<Microsoft.AspNetCore.Mvc.FromServicesAttribute>() is not null
        || typeof(HttpContext).IsAssignableFrom(parameter.ParameterType)
        || parameter.ParameterType == typeof(CancellationToken);

    private static bool UnderAPrefix(string key) =>
        PressRouteRegistry.Prefixes.Any(prefix => (Path(key) + "/").StartsWith(prefix, StringComparison.Ordinal));

    /// <summary>
    /// The names a parameter, an [AsParameters] property or a positional record's constructor parameter binds from the query,
    /// the route, a header or the form.
    /// </summary>
    private static IEnumerable<string> BoundNamesOf(ICustomAttributeProvider member) =>
        member.GetCustomAttributes(inherit: true).SelectMany(attribute => attribute switch
        {
            IFromQueryMetadata query => [query.Name],
            IFromRouteMetadata route => [route.Name],
            IFromHeaderMetadata header => [header.Name],
            IFromFormMetadata form => [form.Name],
            _ => Array.Empty<string?>(),
        }).OfType<string>();

    private static string Path(string key) => key[(key.IndexOf(' ', StringComparison.Ordinal) + 1)..];

    /// <summary>Every member of a bindable type (recursively) whose CLR or JSON name mentions an exercise.</summary>
    private static IEnumerable<string> ExerciseMembersOf(Type type, int depth)
    {
        type = Nullable.GetUnderlyingType(type) ?? type;
        if (depth > 4 || type == typeof(string))
        {
            yield break;
        }

        // Collections first (System.Collections.Generic would otherwise be skipped below with the framework types).
        if (type.IsArray || (type.IsGenericType && type.GetGenericArguments().Length == 1 && typeof(System.Collections.IEnumerable).IsAssignableFrom(type)))
        {
            var element = type.IsArray ? type.GetElementType()! : type.GetGenericArguments()[0];
            foreach (var member in ExerciseMembersOf(element, depth + 1))
            {
                yield return member;
            }

            yield break;
        }

        if (IsNotABody(type))
        {
            yield break;
        }

        // Gate-3 W-1: a positional record's [FromHeader(Name = …)] (etc.) sits on the CONSTRUCTOR parameter, not the
        // property, so the constructor parameters are read too (their names and their bound names).
        foreach (var parameter in type.GetConstructors(BindingFlags.Public | BindingFlags.Instance).SelectMany(c => c.GetParameters()))
        {
            if ((parameter.Name?.Contains("exercise", StringComparison.OrdinalIgnoreCase) ?? false)
                || BoundNamesOf(parameter).Any(bound => bound.Contains("exercise", StringComparison.OrdinalIgnoreCase)))
            {
                yield return $"{type.Name}({parameter.Name})";
            }
        }

        foreach (var property in type.GetProperties(BindingFlags.Public | BindingFlags.Instance))
        {
            var json = property.GetCustomAttribute<JsonPropertyNameAttribute>()?.Name ?? property.Name;
            if (property.Name.Contains("exercise", StringComparison.OrdinalIgnoreCase)
                || json.Contains("exercise", StringComparison.OrdinalIgnoreCase)
                || BoundNamesOf(property).Any(bound => bound.Contains("exercise", StringComparison.OrdinalIgnoreCase)))
            {
                yield return $"{type.Name}.{property.Name}";
            }

            foreach (var nested in ExerciseMembersOf(property.PropertyType, depth + 1))
            {
                yield return nested;
            }
        }
    }

    private static bool IsNotABody(Type type) =>
        type.IsPrimitive
        || type.IsEnum
        || type == typeof(string)
        || type == typeof(Guid)
        || type == typeof(decimal)
        || type == typeof(DateTimeOffset)
        || type == typeof(DateTime)
        || type == typeof(CancellationToken)
        || typeof(HttpContext).IsAssignableFrom(type)
        || type.Namespace is { } ns && (ns.StartsWith("Microsoft.", StringComparison.Ordinal) || ns.StartsWith("System", StringComparison.Ordinal))
        || (type.Namespace?.StartsWith("Pulse.WebApi.Features", StringComparison.Ordinal) == true && type.Name.EndsWith("Service", StringComparison.Ordinal));
}
