namespace Pulse.WebApi.Features.Identity.Credentials;

using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;

/// <summary>
/// The wall-clock floor of the two forgot-password routes (identity-auth-roles/21, decision 9), bound from
/// <see cref="SectionName"/>. Like <c>StaffSignInTimingOptions</c>, the PRODUCTION floor is this class's own default: a
/// missing, blank or negative setting yields <see cref="DefaultFloorMilliseconds"/>, never 0. Only test hosts set 0.
/// </summary>
/// <remarks>
/// Forgot-password does no KDF work. What differs between an unknown and a known email is a few indexed reads, one
/// short transaction (the token, the voiding statement, the audit or telemetry row) and the hand-off to
/// <see cref="IPulseMailer"/>. The floor hides those: every answered request ends no earlier than <c>start + floor</c>.
/// 1 s leaves room for a provider call once #895 plugs a real sender in; retune per environment if a sender is slower
/// (an attempt that runs past the floor is not padded, so a slow sender would show above it).
/// </remarks>
public sealed class ForgotPasswordTimingOptions
{
    /// <summary>The configuration section the floor binds from.</summary>
    public const string SectionName = "Authentication:ForgotPasswordTiming";

    /// <summary>The production floor of a forgot-password request, in milliseconds.</summary>
    public const int DefaultFloorMilliseconds = 1000;

    /// <summary>The floor in milliseconds. Unset or negative means <see cref="DefaultFloorMilliseconds"/>; only tests set 0.</summary>
    public int? FloorMilliseconds { get; set; }

    /// <summary>The effective floor.</summary>
    public TimeSpan Floor => TimeSpan.FromMilliseconds(FloorMilliseconds is { } value and >= 0 ? value : DefaultFloorMilliseconds);
}

/// <summary>
/// Enforces the forgot-password wall-clock floor (the <c>StaffSignInTiming</c> pattern), measured and slept on the
/// injected <see cref="TimeProvider"/> so a test can drive it.
/// </summary>
public sealed class ForgotPasswordTiming
{
    private readonly TimeProvider _timeProvider;

    /// <summary>Creates the floor enforcer.</summary>
    /// <param name="options">The bound floor.</param>
    /// <param name="timeProvider">The clock elapsed time is measured and the delay is slept on.</param>
    public ForgotPasswordTiming(IOptions<ForgotPasswordTimingOptions> options, TimeProvider timeProvider)
    {
        ArgumentNullException.ThrowIfNull(options);
        ArgumentNullException.ThrowIfNull(timeProvider);

        Floor = (options.Value ?? new ForgotPasswordTimingOptions()).Floor;
        _timeProvider = timeProvider;
    }

    /// <summary>The floor.</summary>
    public TimeSpan Floor { get; }

    /// <summary>Marks the start of a request.</summary>
    /// <returns>The start timestamp, for <see cref="WaitForFloorAsync"/>.</returns>
    public long Start() => _timeProvider.GetTimestamp();

    /// <summary>Waits until <see cref="Floor"/> has elapsed since <paramref name="start"/>; returns at once past it.</summary>
    /// <param name="start">The timestamp from <see cref="Start"/>.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A task completing at the floor.</returns>
    public Task WaitForFloorAsync(long start, CancellationToken cancellationToken)
    {
        var remaining = Floor - _timeProvider.GetElapsedTime(start);
        return remaining > TimeSpan.Zero
            ? Task.Delay(remaining, _timeProvider, cancellationToken)
            : Task.CompletedTask;
    }
}

/// <summary>
/// The in-memory per-email limit of the forgot-password routes (identity-auth-roles/21 AC "Forgot": rate-limited per
/// email hash; decision 9): at most <see cref="PermitLimit"/> requests per <see cref="Window"/> for one key. An excess
/// request is answered exactly like any other (202) and simply sends nothing. A process-local singleton: a restart or a
/// second instance resets it, which costs at most a few extra emails to an address that asked for them.
/// </summary>
/// <remarks>
/// <para>
/// <b>Keys are hashes.</b> A key is the SHA-256 of the route's scope and the normalized email; the address itself is
/// never held in memory past the call, logged, or used as a dictionary key.
/// </para>
/// <para>
/// <b>Bounded.</b> At most <see cref="MaxTrackedKeys"/> keys are held. Stale keys are swept every
/// <see cref="SweepEvery"/> calls; if the table is still full (a spray of distinct addresses), a NEW key is refused
/// (nothing is sent for it) rather than letting memory grow, while keys already tracked keep their normal budget.
/// </para>
/// </remarks>
public sealed class ForgotPasswordEmailLimiter
{
    /// <summary>Requests allowed per key per <see cref="Window"/>.</summary>
    public const int PermitLimit = 3;

    /// <summary>The most keys held at once.</summary>
    public const int MaxTrackedKeys = 100_000;

    /// <summary>How many calls pass between sweeps of stale keys.</summary>
    public const int SweepEvery = 1_000;

    /// <summary>The shortest gap between sweeps forced by a full table (a full table never sweeps on every call).</summary>
    public static readonly TimeSpan FullTableSweepInterval = TimeSpan.FromSeconds(30);

    /// <summary>The sliding window of the per-key budget.</summary>
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(15);

    private readonly ConcurrentDictionary<string, Queue<DateTimeOffset>> _buckets = new(StringComparer.Ordinal);
    private readonly TimeProvider _timeProvider;
    private long _calls;
    private long _count;
    private long _lastFullSweepTicks = long.MinValue;

    /// <summary>Creates the limiter.</summary>
    /// <param name="timeProvider">The clock the window is measured on.</param>
    public ForgotPasswordEmailLimiter(TimeProvider timeProvider)
    {
        ArgumentNullException.ThrowIfNull(timeProvider);
        _timeProvider = timeProvider;
    }

    /// <summary>The key of <paramref name="normalizedEmail"/> on a route scope: an upper-case hex SHA-256.</summary>
    /// <param name="scope">The route scope (<c>staff</c>, or <c>participant:{exerciseId}</c>).</param>
    /// <param name="normalizedEmail">The trimmed, lower-cased email.</param>
    /// <returns>The key.</returns>
    public static string KeyFor(string scope, string normalizedEmail)
    {
        ArgumentException.ThrowIfNullOrEmpty(scope);
        ArgumentException.ThrowIfNullOrEmpty(normalizedEmail);
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"{scope}\n{normalizedEmail}")));
    }

    /// <summary>
    /// A short, non-reversible handle of an email for a structured log line (the first 12 hex characters of its
    /// SHA-256): enough to correlate repeated requests, never the address.
    /// </summary>
    /// <param name="normalizedEmail">The trimmed, lower-cased email.</param>
    /// <returns>The handle.</returns>
    public static string LogHandle(string normalizedEmail)
    {
        ArgumentException.ThrowIfNullOrEmpty(normalizedEmail);
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(normalizedEmail)))[..12];
    }

    /// <summary>Spends one request of <paramref name="key"/>'s budget, if any is left.</summary>
    /// <param name="key">The key from <see cref="KeyFor"/>.</param>
    /// <returns><c>true</c> when the request may proceed; <c>false</c> when it must send nothing.</returns>
    public bool TryAcquire(string key)
    {
        ArgumentException.ThrowIfNullOrEmpty(key);
        var now = _timeProvider.GetUtcNow();

        // The size is an approximate Interlocked counter (ConcurrentDictionary.Count takes every lock), and a full table
        // sweeps at most once per FullTableSweepInterval, so a spray of distinct emails cannot make every call walk it.
        if (Interlocked.Increment(ref _calls) % SweepEvery == 0 || ShouldSweepFullTable(now))
        {
            Sweep(now);
        }

        if (!_buckets.TryGetValue(key, out var bucket))
        {
            if (Interlocked.Read(ref _count) >= MaxTrackedKeys)
            {
                return false;
            }

            var created = new Queue<DateTimeOffset>();
            bucket = _buckets.GetOrAdd(key, created);
            if (ReferenceEquals(bucket, created))
            {
                Interlocked.Increment(ref _count);
            }
        }

        lock (bucket)
        {
            while (bucket.Count > 0 && now - bucket.Peek() >= Window)
            {
                bucket.Dequeue();
            }

            if (bucket.Count >= PermitLimit)
            {
                return false;
            }

            bucket.Enqueue(now);
            return true;
        }
    }

    private bool ShouldSweepFullTable(DateTimeOffset now)
    {
        if (Interlocked.Read(ref _count) < MaxTrackedKeys)
        {
            return false;
        }

        var last = Interlocked.Read(ref _lastFullSweepTicks);
        if (last != long.MinValue && now.UtcTicks - last < FullTableSweepInterval.Ticks)
        {
            return false;
        }

        // One caller wins the sweep; the rest go on without walking the table.
        return Interlocked.CompareExchange(ref _lastFullSweepTicks, now.UtcTicks, last) == last;
    }

    private void Sweep(DateTimeOffset now)
    {
        foreach (var (key, bucket) in _buckets)
        {
            bool stale;
            lock (bucket)
            {
                stale = bucket.Count == 0 || now - bucket.Last() >= Window;
            }

            if (stale)
            {
                if (_buckets.TryRemove(new KeyValuePair<string, Queue<DateTimeOffset>>(key, bucket)))
                {
                    Interlocked.Decrement(ref _count);
                }
            }
        }
    }
}
