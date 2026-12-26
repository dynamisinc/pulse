namespace Pulse.WebApi.Features.Diagnostics;

using System.Globalization;

/// <summary>
/// The worst second of processor use between two reports (#1039). Azure's own figures are one-minute averages, which hide
/// a slow spell of a few seconds. Counts the whole server, not only this app, and the time its host withheld ("steal").
/// </summary>
internal sealed class ServerCpuReadings
{
    private const string LinuxStatFile = "/proc/stat";

    private readonly Func<string?> _readStatLine;
    private Totals? _previous;
    private double _busy;
    private double _steal;
    private bool _any;

    /// <summary>Creates the readings.</summary>
    /// <param name="readStatLine">Reads the first line of Linux's <c>/proc/stat</c>; null where there is none.</param>
    public ServerCpuReadings(Func<string?>? readStatLine = null) => _readStatLine = readStatLine ?? ReadStatLine;

    /// <summary>Takes one reading. Call it about once a second.</summary>
    public void Sample()
    {
        if (Parse(_readStatLine()) is not { } current)
        {
            return;
        }

        if (_previous is { } previous && current.All > previous.All)
        {
            var all = (double)(current.All - previous.All);
            _busy = Math.Max(_busy, 100 * (current.Busy - previous.Busy) / all);
            _steal = Math.Max(_steal, 100 * (current.Steal - previous.Steal) / all);
            _any = true;
        }

        _previous = current;
    }

    /// <summary>The worst second since the last call, then starts over.</summary>
    /// <returns>Metric names and values; none when nothing was read.</returns>
    public IReadOnlyDictionary<string, double> TakeWorst()
    {
        var worst = new Dictionary<string, double>(StringComparer.Ordinal);
        if (_any)
        {
            worst["pulse.server.cpu_worst_second_pct"] = _busy;
            worst["pulse.server.steal_worst_second_pct"] = _steal;
        }

        (_busy, _steal, _any) = (0, 0, false);
        return worst;
    }

    private static string? ReadStatLine()
    {
        if (!File.Exists(LinuxStatFile))
        {
            return null;
        }

        using var reader = new StreamReader(LinuxStatFile);
        return reader.ReadLine();
    }

    /// <summary>Parses <c>cpu user nice system idle iowait irq softirq steal ...</c>. What follows is already in user and nice.</summary>
    private static Totals? Parse(string? line)
    {
        var parts = line?.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (parts is not ["cpu", ..] || parts.Length < 9)
        {
            return null;
        }

        var ticks = new long[8];
        for (var i = 0; i < ticks.Length; i++)
        {
            if (!long.TryParse(parts[i + 1], NumberStyles.None, CultureInfo.InvariantCulture, out ticks[i]))
            {
                return null;
            }
        }

        var busy = ticks[0] + ticks[1] + ticks[2] + ticks[5] + ticks[6];
        return new Totals(busy, ticks[7], ticks.Sum());
    }

    private readonly record struct Totals(long Busy, long Steal, long All);
}
