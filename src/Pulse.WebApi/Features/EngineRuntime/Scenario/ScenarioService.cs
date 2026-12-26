namespace Pulse.WebApi.Features.EngineRuntime.Scenario;

using System.Collections.Generic;
using System.Diagnostics.CodeAnalysis;
using System.Linq;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Ops.EngineContentSeed;
using Pulse.WebApi.Features.Social;

/// <summary>The outcome of reading or saving a scenario; exactly one of the three is meaningful.</summary>
/// <param name="Scenario">The scenario on success.</param>
/// <param name="Error">What is wrong with the request, in words staff can act on.</param>
public sealed record ScenarioResult(ScenarioDto? Scenario, string? Error = null)
{
    /// <summary>No exercise could be resolved for the caller (401, fail closed).</summary>
    public static ScenarioResult Unresolved { get; } = new(Scenario: null);
}

/// <summary>
/// Reads and saves what the AI plays in the current exercise (engine-content-seed story 04). Saving in a live exercise starts
/// the story over with the new text; before that it only stores it.
/// </summary>
/// <remarks>
/// Scope comes only from <see cref="IExerciseContext"/> (COR-001). Every text field is sanitized and reduced to one line
/// before it is stored, because it becomes part of the model's instructions.
/// </remarks>
public sealed partial class ScenarioService
{
    /// <summary>The XC-004 event recorded when staff save a scenario.</summary>
    public const string ScenarioUpdatedEventType = "exercise.scenario.updated";

    private const string DefaultPace = "standard";

    private static readonly Dictionary<string, string> CurveByPace = new(StringComparer.Ordinal)
    {
        ["slow"] = "Slow burn",
        [DefaultPace] = "Standard",
        ["fast"] = "Flash panic",
    };

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ICurrentStaffSessionAccessor _staffSession;
    private readonly PersonaCastSeeder _cast;
    private readonly ScenarioLoopStarter _starter;
    private readonly EngineAutonomyRegistry _autonomy;
    private readonly PauseTierRegistry _pauseTiers;
    private readonly TimeProvider _timeProvider;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request's exercise-scoped context.</param>
    /// <param name="exerciseContext">The server-resolved exercise.</param>
    /// <param name="staffSession">Who is saving.</param>
    /// <param name="cast">Reads who the AI may post as.</param>
    /// <param name="starter">Starts the story in a live exercise.</param>
    /// <param name="autonomy">Says whether the kill switch stopped the AI.</param>
    /// <param name="pauseTiers">Says whether a controller paused the AI.</param>
    /// <param name="timeProvider">The server wall clock.</param>
    public ScenarioService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ICurrentStaffSessionAccessor staffSession,
        PersonaCastSeeder cast,
        ScenarioLoopStarter starter,
        EngineAutonomyRegistry autonomy,
        PauseTierRegistry pauseTiers,
        TimeProvider timeProvider)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(staffSession);
        ArgumentNullException.ThrowIfNull(cast);
        ArgumentNullException.ThrowIfNull(starter);
        ArgumentNullException.ThrowIfNull(autonomy);
        ArgumentNullException.ThrowIfNull(pauseTiers);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _staffSession = staffSession;
        _cast = cast;
        _starter = starter;
        _autonomy = autonomy;
        _pauseTiers = pauseTiers;
        _timeProvider = timeProvider;
    }

    /// <summary>Reads the current exercise's scenario.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The scenario, or unresolved.</returns>
    public async Task<ScenarioResult> GetAsync(CancellationToken cancellationToken = default)
    {
        if (await ExerciseAsync(cancellationToken) is not { } exercise)
        {
            return ScenarioResult.Unresolved;
        }

        var row = await _dbContext.ExerciseScenarios.AsNoTracking().SingleOrDefaultAsync(cancellationToken);
        return new ScenarioResult(await ProjectAsync(exercise, row, cancellationToken));
    }

    /// <summary>Saves the current exercise's scenario and, in a live exercise, starts it from the beginning.</summary>
    /// <param name="request">The new text.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The stored scenario, an error, or unresolved.</returns>
    public async Task<ScenarioResult> SaveAsync(UpdateScenarioRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        if (await ExerciseAsync(cancellationToken) is not { } exercise)
        {
            return ScenarioResult.Unresolved;
        }

        if (!TryText(request.Situation, "Situation", ExerciseScenario.MaxSituationLength, out var situation, out var error)
            || !TryText(request.Concern, "What the public is worried about", ExerciseScenario.MaxConcernLength, out var concern, out error)
            || !TryText(request.Expectation, "What officials should say", ExerciseScenario.MaxExpectationLength, out var expectation, out error)
            || !TryHashtag(request.Hashtag, out var hashtag, out error))
        {
            return new ScenarioResult(Scenario: null, error);
        }

        var window = request.ResponseWindowMinutes ?? StarterStorylineFactory.DefaultResponseWindowMinutes;
        if (window is < StarterStorylineFactory.MinResponseWindowMinutes or > StarterStorylineFactory.MaxResponseWindowMinutes)
        {
            return new ScenarioResult(
                Scenario: null,
                $"Minutes before the public reacts must be {StarterStorylineFactory.MinResponseWindowMinutes} to {StarterStorylineFactory.MaxResponseWindowMinutes}.");
        }

        if (!CurveByPace.TryGetValue(request.Pace ?? DefaultPace, out var curveName))
        {
            return new ScenarioResult(Scenario: null, "Pace must be slow, standard or fast.");
        }

        var row = await _dbContext.ExerciseScenarios.SingleOrDefaultAsync(cancellationToken);
        if (row is null)
        {
            row = new ExerciseScenario { ExerciseId = exercise.Id };
            _dbContext.ExerciseScenarios.Add(row);
        }

        var staff = await _staffSession.GetCurrentStaffSessionAsync(cancellationToken);
        var now = _timeProvider.GetUtcNow();
        row.StorylineId = Guid.NewGuid();
        row.Situation = situation;
        row.Concern = concern;
        row.Expectation = expectation;
        row.Hashtag = hashtag;
        row.ResponseWindowMinutes = window;
        row.CurveName = curveName;
        row.IsStarter = false;
        row.StorylineStateJson = null;
        row.UpdatedAt = now;
        row.UpdatedByStaffUserId = staff?.StaffUserId;

        _dbContext.TelemetryEvents.Add(new TelemetryEvent
        {
            EventId = Guid.NewGuid().ToString(),
            SchemaVersion = "v0",
            ExerciseId = exercise.Id,
            EventType = ScenarioUpdatedEventType,
            Channel = "system",
            Actor = new TelemetryActor
            {
                Kind = "system",
                ActingHumanId = staff?.StaffUserId.ToString(),
                SessionId = staff?.SessionId.ToString(),
            },
            WallClockTime = now,
            ScenarioTime = exercise.CurrentScenarioTime ?? now,
            TimeZone = exercise.TimeZone,
            Target = new TelemetryTarget { EntityType = "exercise", EntityId = exercise.Id.ToString() },
            Payload = JsonSerializer.Serialize(new
            {
                storylineId = row.StorylineId.ToString(),
                storylineTitle = concern,
                responseWindowMinutes = window,
                pace = request.Pace ?? DefaultPace,
            }),
            EmittedAt = now,
        });
        await _dbContext.SaveChangesAsync(cancellationToken);

        // Saved: the story must follow even if this client has gone.
        await _starter.StartAsync(exercise.Id, replace: true, CancellationToken.None);
        return new ScenarioResult(await ProjectAsync(exercise, row, cancellationToken));
    }

    private static bool TryText(string? raw, string label, int maxLength, out string value, [NotNullWhen(false)] out string? error)
    {
        // Bounded before the sanitizer runs, then again on what is stored.
        value = raw is null || raw.Length > maxLength * 4
            ? raw ?? string.Empty
            : Whitespace().Replace(PostSanitizer.Sanitize(raw), " ").Trim();
        error = value.Length == 0 ? $"{label} is required."
            : value.Length > maxLength ? $"{label} must be {maxLength} characters or fewer."
            : null;
        return error is null;
    }

    private static bool TryHashtag(string? raw, out string? hashtag, [NotNullWhen(false)] out string? error)
    {
        error = null;
        hashtag = null;
        var bare = raw?.Trim().TrimStart('#') ?? string.Empty;
        if (bare.Length == 0)
        {
            return true;
        }

        if (bare.Length >= ExerciseScenario.MaxHashtagLength || !HashtagWord().IsMatch(bare))
        {
            error = $"Hashtag must be one word of letters, digits or underscores, {ExerciseScenario.MaxHashtagLength - 1} characters or fewer.";
            return false;
        }

        hashtag = "#" + bare;
        return true;
    }

    private async Task<Exercise?> ExerciseAsync(CancellationToken cancellationToken)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return null;
        }

        // org-scope-exempt(ResolvedScope): exerciseId comes from IExerciseContext, never the request, so this read stays
        // inside the caller's own exercise and therefore their own tenant.
        return await _dbContext.Exercises.AsNoTracking().SingleOrDefaultAsync(e => e.Id == exerciseId, cancellationToken);
    }

    private async Task<ScenarioDto> ProjectAsync(Exercise exercise, ExerciseScenario? row, CancellationToken cancellationToken) =>
        new()
        {
            ExerciseId = exercise.Id.ToString(),
            Saved = row is not null,
            IsStarter = row?.IsStarter ?? false,
            Situation = row?.Situation ?? string.Empty,
            Concern = row?.Concern ?? string.Empty,
            Expectation = row?.Expectation ?? string.Empty,
            Hashtag = row?.Hashtag,
            ResponseWindowMinutes = row?.ResponseWindowMinutes ?? StarterStorylineFactory.DefaultResponseWindowMinutes,
            Pace = CurveByPace.FirstOrDefault(pair => pair.Value == row?.CurveName).Key ?? DefaultPace,
            Running = _starter.IsRunning(exercise.Id),
            Held = ReactionLoopDriver.HoldsTheEngine(exercise.Status)
                || _pauseTiers.GetTier(exercise.Id) is PauseTier.Engine or PauseTier.Freeze
                || _autonomy.GetOrCreate(exercise.Id).IsGenerationStopped,
            ExerciseLive = ScenarioLoopStarter.RunsIn(exercise.Status),
            CastCount = (await _cast.ReadCastAsync(exercise.Id, cancellationToken)).Count,
            UpdatedAt = row?.UpdatedAt,
        };

    [GeneratedRegex(@"\s+")]
    private static partial Regex Whitespace();

    [GeneratedRegex(@"^[\p{L}\p{Nd}_]+$")]
    private static partial Regex HashtagWord();
}
