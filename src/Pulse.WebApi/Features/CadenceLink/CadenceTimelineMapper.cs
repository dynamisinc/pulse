namespace Pulse.WebApi.Features.CadenceLink;

using Pulse.WebApi.Features.Evaluation;

/// <summary>Turns a page of the evaluation timeline into what Cadence may show its exercise staff.</summary>
internal static class CadenceTimelineMapper
{
    /// <summary>
    /// Leaves out setup content, the people behind accounts, and the text of anything taken down or retracted.
    /// </summary>
    /// <param name="page">The staff page.</param>
    /// <returns>The page for Cadence. It can hold fewer rows than were asked for, so only its cursor says where it ends.</returns>
    public static CadenceTimelineDto ToDto(TimelinePageDto page) => new()
    {
        NextBefore = page.NextBefore,
        Items = page.Items
            .Where(item => !item.Flags.Setup)
            .Select(item => new CadenceTimelineItemDto
            {
                Id = item.Id,
                Kind = item.Kind,
                Channel = item.Channel,
                Origin = item.Origin,
                ScenarioTime = item.ScenarioTime,
                WallClockTime = item.WallClockTime,
                Name = item.ActorName,
                Handle = item.PersonaHandle,
                Text = IsWithdrawn(item) ? null : item.Text,
                TargetId = item.Target.Id,
                ParentId = item.Target.ParentId,
            })
            .ToList(),
    };

    private static bool IsWithdrawn(TimelineItemDto item) =>
        item.Flags.TakenDown
        || item.Flags.Retracted
        || item.Kind is TimelineVocabulary.KindTakedown or TimelineVocabulary.KindContentRetracted;
}
