namespace Pulse.LoadTest.Tests;

using System.Text.Json.Nodes;
using FluentAssertions;

/// <summary>The AI-engine-on mode (#933): opt-in, refused unless the exercise's engine is seeded with a live provider.</summary>
public class EngineOnTests
{
    private const string Demo = "7e1c2f00-1111-4222-8333-444455556666";

    private static LoadTestConfig Load(params string[] extra) =>
        LoadTestConfig.Load(["--api-host", "loadtest-api.example.com", "--join-urls", "links.csv", "--demo-exercise-id", Demo, .. extra]);

    private static ApiResult Settings(string json) => new(200, JsonNode.Parse(json));

    [Fact]
    public void Engine_IsOffByDefault_AndHoldsTheTierAtEnginePaused()
    {
        Load().EngineOn.Should().BeFalse();
        LoadTestRunner.StepTier(false).Should().Be("engine");
    }

    [Fact]
    public void EngineOnFlag_RunsTheStepsAtTierRunning()
    {
        var config = Load("--engine-on", "--steps", "40");
        config.EngineOn.Should().BeTrue();
        config.Validate().Should().BeEmpty();
        LoadTestRunner.StepTier(config.EngineOn).Should().Be("running");
    }

    [Fact]
    public void ApproveBeat_IsBounded()
    {
        var config = Load("--engine-on");
        config.EngineApproveSeconds = 1;
        config.Validate().Should().ContainSingle(p => p.Contains("engineApproveSeconds"));
    }

    [Fact]
    public void EngineReady_WhenALoopIsRegistered_AndTheProviderIsLive() =>
        LoadTestRunner.EngineNotReady(Settings("""{"effectiveProvider":"AzureOpenAI","ambientPolicy":{"voiceablePersonaIds":["a"]}}""")).Should().BeNull();

    [Theory]
    [InlineData("""{"effectiveProvider":"AzureOpenAI","ambientPolicy":{"voiceablePersonaIds":null}}""", "no engine loop")]
    [InlineData("""{"effectiveProvider":"AzureOpenAI","ambientPolicy":{}}""", "no engine loop")]
    [InlineData("""{"effectiveProvider":"Fake","ambientPolicy":{"voiceablePersonaIds":[]}}""", "Fake")]
    [InlineData("""{"ambientPolicy":{"voiceablePersonaIds":[]}}""", "Fake")]
    [InlineData("""{"effectiveProvider":"Off","ambientPolicy":{"voiceablePersonaIds":[]}}""", "switched off")]
    public void EngineNotReady_SaysWhy(string json, string reason) =>
        LoadTestRunner.EngineNotReady(Settings(json)).Should().Contain(reason);

    [Fact]
    public void EngineNotReady_OnARefusedRead() =>
        LoadTestRunner.EngineNotReady(new ApiResult(403, null)).Should().Contain("403");

    [Fact]
    public void WaitingDrafts_TakesTheIdsAndCountsThePosts()
    {
        var (ids, posts) = LoadTestRunner.WaitingDrafts(JsonNode.Parse("""[{"draftId":"d1","posts":[{},{}]},{"draftId":"d2","posts":[{}]},{"posts":[{}]}]"""));
        ids.Should().Equal("d1", "d2");
        posts.Should().Be(3);
        LoadTestRunner.WaitingDrafts(null).Ids.Should().BeEmpty();
    }
}
