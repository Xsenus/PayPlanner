using System.Text.Json;
using System.Xml.Linq;
using PayPlanner.TestShards;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class TestShardCoverageTests
{
    [Theory]
    [InlineData(4)]
    [InlineData(16)]
    public void LargeSerialFixturesSpreadWithoutChangingLanesOrSplittingMethods(int shards)
    {
        using var f = new Fixture();
        var names = Enumerable.Range(0, shards).Select(i => $"Tests.Clones.Check{i}")
            .Concat(Enumerable.Range(0, shards / 2).Select(i => $"Tests.Other{i}.Check")).ToArray();
        var cases = names.SelectMany(name => new[] { "A", "B" }.Select(row =>
            new DiscoveredCase(Guid.NewGuid(), name, $"{name}({row})"))).ToArray();
        var estimates = names.Select(name => new MethodTiming(name,
            TimeSpan.FromSeconds(name.StartsWith("Tests.Clones.", StringComparison.Ordinal) ? 35 : 50).Ticks, 2)).ToArray();
        var profile = ExecutionProfile.Bounded() with { ReviewedMethods = [] };
        TestPlan Create(int version, bool reverse = false) => ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts,
            reverse ? cases.Reverse() : cases, shards, reverse ? estimates.Reverse().ToArray() : estimates,
            profile with { SchemaVersion = version }, weightExclusiveLoad: true);
        var legacy = Create(ExecutionProfile.GeneratedRowsVersion);
        var current = Create(ExecutionProfile.FixtureHeadroomVersion);
        ShardPlan.Validate(legacy);
        ShardPlan.Validate(current);
        Assert.Equal(JsonSerializer.Serialize(current), JsonSerializer.Serialize(Create(profile.SchemaVersion, true)));
        Assert.Equal(legacy.Cases.Select(c => c with { Shard = 0 }), current.Cases.Select(c => c with { Shard = 0 }));
        static int[] CloneCounts(TestPlan plan) => plan.Cases.GroupBy(c => c.Shard)
            .Select(g => g.Count(c => c.FullyQualifiedName.StartsWith("Tests.Clones.", StringComparison.Ordinal))).ToArray();
        Assert.Contains(0, CloneCounts(legacy));
        Assert.Equal(Enumerable.Repeat(2, shards), CloneCounts(current));
        Assert.All(current.Cases.GroupBy(c => c.FullyQualifiedName), g => Assert.Single(g.Select(c => c.Shard).Distinct()));
        Assert.All(current.Cases, c => Assert.Equal("exclusive", ExecutionScheduling.Lane(current, c.FullyQualifiedName)));
    }

    [Theory]
    [InlineData(121, true)]
    [InlineData(140, false)]
    public void SerialFixtureHeadroomOnlyBreaksClosePlacementDecisions(int otherSeconds, bool spread)
    {
        using var f = new Fixture();
        var weights = new[] { ("Tests.One.X", otherSeconds), ("Tests.Two.X", otherSeconds),
            ("Tests.Three.X", otherSeconds), ("Tests.Sql.A", 100), ("Tests.Sql.B", 80) };
        var rows = weights.Select(x => new DiscoveredCase(Guid.NewGuid(), x.Item1, x.Item1)).ToArray();
        var times = weights.Select(x => new MethodTiming(x.Item1, TimeSpan.FromSeconds(x.Item2).Ticks, 1)).ToArray();
        bool Split(int version)
        {
            var profile = ExecutionProfile.Bounded() with { SchemaVersion = version, ReviewedMethods = [] };
            var plan = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, rows, 4, times, profile,
                weightExclusiveLoad: true);
            ShardPlan.Validate(plan);
            return plan.Cases.Where(c => c.FullyQualifiedName.StartsWith("Tests.Sql.", StringComparison.Ordinal))
                .Select(c => c.Shard).Distinct().Count() == 2;
        }
        Assert.False(Split(ExecutionProfile.SpreadFixturesVersion));
        Assert.Equal(spread, Split(ExecutionProfile.FixtureHeadroomVersion));
    }

    [Theory]
    [InlineData(4)]
    [InlineData(16)]
    public void BoundedPlanKeepsSmallFixturesInOneHostPerLaneWithoutChangingIsolation(int shards)
    {
        using var f = new Fixture();
        var cases = (from type in Enumerable.Range(0, shards * 8)
                     from method in Enumerable.Range(0, 6)
                     from row in Enumerable.Range(0, 2)
                     let name = $"Tests.Fixture{type:D3}.Check{method}"
                     select new DiscoveredCase(Guid.NewGuid(), name, $"{name}({row})")).ToArray();
        var timings = cases.GroupBy(c => c.FullyQualifiedName).Select(g => new MethodTiming(g.Key,
            g.Key[^1] < '2' ? TimeSpan.TicksPerMillisecond : 2 * TimeSpan.TicksPerSecond, g.Count())).ToArray();
        // The last two methods in every class have timings but no resource review.
        var profile = ExecutionProfile.Bounded() with
        {
            ReviewedMethods = timings.Select(t => t.FullyQualifiedName).Where(name => name[^1] < '4').ToArray()
        };
        TestPlan Create(ExecutionProfile policy, bool reverse = false) => ShardPlan.Create(f.Plan.Revision,
            "tests.dll", f.Plan.Artifacts, reverse ? cases.Reverse() : cases, shards,
            reverse ? timings.Reverse().ToArray() : timings, policy, weightExclusiveLoad: true);
        var previous = Create(profile with { SchemaVersion = 1 });
        var current = Create(profile);
        ShardPlan.Validate(previous);
        ShardPlan.Validate(current);
        Assert.Equal(JsonSerializer.Serialize(current), JsonSerializer.Serialize(Create(profile, true)));
        Assert.Equal(previous.Cases.Select(c => c with { Shard = 0 }), current.Cases.Select(c => c with { Shard = 0 }));
        Assert.Equal(shards, current.Cases.Select(c => c.Shard).Distinct().Count());

        var batches = Enumerable.Range(0, shards).SelectMany(i => ExecutionScheduling.Batches(current, i, batchCount: 2)).ToArray();
        Assert.Equal(cases.Select(c => c.Id).Order(), batches.SelectMany(b => b.Cases).Select(c => c.Id).Order());
        foreach (var batch in batches)
        {
            Assert.All(batch.Cases, c => Assert.Equal(c.FullyQualifiedName[^1] switch
            {
                < '2' => "fast",
                < '4' => "heavy",
                _ => "exclusive"
            }, batch.Lane));
        }
        var hosts = batches.SelectMany(b => b.Cases.Select(c => (Class: c.FullyQualifiedName.Split('.')[1], b.Lane, c.Shard, b.Id)));
        Assert.All(hosts.GroupBy(row => (row.Class, row.Lane)), group =>
            Assert.Single(group.Select(row => (row.Shard, row.Id)).Distinct()));
    }

    [Fact]
    public void HostedPlanningDoesNotCountAnIndivisibleSlowTestAsTwoParallelHalves()
    {
        using var f = new Fixture();
        var cases = Enumerable.Range(0, 10).Select(i => new DiscoveredCase(Guid.NewGuid(),
            $"Tests.Fixture{i}.Check", $"row {i}")).ToArray();
        var timings = cases.Select((row, index) => new MethodTiming(row.FullyQualifiedName,
            TimeSpan.FromSeconds(index switch { 0 => 100, < 4 => 40, _ => 10 }).Ticks, 1)).ToArray();
        var profile = ExecutionProfile.Bounded() with { ReviewedMethods = [cases[0].FullyQualifiedName] };
        var plan = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, cases, 4, timings, profile, true);
        var slowShard = plan.Cases.Single(c => c.Id == cases[0].Id).Shard;
        Assert.Single(plan.Cases, c => c.Shard == slowShard);
        Assert.All(plan.Cases.Where(c => c.Shard != slowShard), c =>
            Assert.Equal("exclusive", ExecutionScheduling.Lane(plan, c.FullyQualifiedName)));
        ShardPlan.Validate(plan);
    }

    [Fact]
    public void FixturePackingPreservesSeparateUnmeasuredMethodsLargeTheoriesAndMinimumWidth()
    {
        using var f = new Fixture();
        var methods = Enumerable.Range(0, 12).Select(i => $"Tests.Shared.Method{i:D2}").ToArray();
        var rows = methods.SelectMany((method, index) => Enumerable.Range(0, index == 0 ? 200 : 1)
            .Select(i => new DiscoveredCase(Guid.NewGuid(), method, $"{method}({i})"))).ToArray();
        var timings = methods.Take(8).Select((m, i) => new MethodTiming(m,
            (i == 1 ? 181 : 1) * TimeSpan.TicksPerSecond, i == 0 ? 200 : 1)).ToArray();
        var profile = ExecutionProfile.Bounded();
        var estimates = timings.ToDictionary(row => row.FullyQualifiedName, row => row.AverageTicks);
        var groups = rows.GroupBy(c => c.FullyQualifiedName).ToArray();
        var packs = ExecutionScheduling.PackFixtures(groups, profile, 4, g => g.Key, g => g.Count(),
            g => (decimal)estimates.GetValueOrDefault(g.Key, 1) * g.Count(), estimates);
        Assert.Equal(7, packs.Length);
        Assert.Single(packs, pack => pack.Length == 6);
        Assert.Equal(200, Assert.Single(packs[0]).Count());
        Assert.All(packs.Where(pack => pack.Any(g => !estimates.ContainsKey(g.Key))), pack => Assert.Single(pack));
        var plan = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, rows, 12, timings, profile);
        Assert.Equal(12, plan.Cases.Select(c => c.Shard).Distinct().Count());
        Assert.All(plan.Cases.GroupBy(c => c.FullyQualifiedName), group => Assert.Single(group.Select(c => c.Shard).Distinct()));
        ShardPlan.Validate(plan);
    }

    [Fact]
    public void ChatRecoveryDeadlineRunsExclusivelyForBothProviders()
    {
        using var f = new Fixture();
        var method = $"{typeof(InternalChatControllerTests).FullName}.{nameof(InternalChatControllerTests.ChatSendRecoveryHostedWorkerUsesFreshScopeAfterCopyProcessing)}";
        var rows = new[] { false, true }.Select(postgres =>
            new DiscoveredCase(Guid.NewGuid(), method, $"{method}(postgres: {postgres})")).ToArray();
        var profile = ExecutionProfile.Bounded() with { ReviewedMethods = [method] };
        var other = Enumerable.Range(0, 3).Select(i => new DiscoveredCase(Guid.NewGuid(), $"Tests.Other.Check{i}", $"other {i}"));
        var plan = ShardPlan.Create(f.Plan.Revision, f.Plan.AssemblyPath, f.Plan.Artifacts, rows.Concat(other), 4,
            [new MethodTiming(method, 3 * TimeSpan.TicksPerSecond, rows.Length)], profile, weightExclusiveLoad: true);
        ShardPlan.Validate(plan);
        Assert.Equal("exclusive", ExecutionScheduling.Lane(plan, method));
        var scheduled = plan.Cases.Where(row => row.FullyQualifiedName == method).ToArray();
        Assert.Equal(rows.Select(row => row.Id).Order(), scheduled.Select(row => row.Id).Order());
        var shard = Assert.Single(scheduled.Select(row => row.Shard).Distinct());
        Assert.Equal($"FullyQualifiedName={method}", ShardPlan.Filter(plan, shard));
    }

    [Fact]
    public void TimingPlanSeparatesSlowMethodsWithoutLosingTheoryRowsOrNewMethods()
    {
        using var f = new Fixture();
        var cases = Enumerable.Range(0, 16).Select(index => new DiscoveredCase(Guid.NewGuid(),
            "Tests.Duration.Method" + index / 2, "row " + index)).ToArray();
        var timings = Enumerable.Range(0, 8).Select(index => new MethodTiming("Tests.Duration.Method" + index,
            index is 0 or 4 ? 900 : 10, 2)).ToArray();
        var plain = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, cases, 4);
        var timed = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, cases, 4, timings);
        decimal Longest(TestPlan plan) => plan.Cases.GroupBy(row => row.Shard)
            .Max(group => group.Sum(row => (decimal)timings.Single(t => t.FullyQualifiedName == row.FullyQualifiedName).AverageTicks));
        Assert.True(Longest(timed) < Longest(plain));
        Assert.Equal(cases.Select(row => row.Id).Order(), timed.Cases.Select(row => row.Id).Order());
        Assert.All(timed.Cases.GroupBy(row => row.FullyQualifiedName), group => Assert.Single(group.Select(row => row.Shard).Distinct()));
        var reversed = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, cases.Reverse(), 4, timings.Reverse().ToArray());
        Assert.Equal(JsonSerializer.Serialize(timed), JsonSerializer.Serialize(reversed));
        ShardPlan.Validate(timed);
        var newCase = new DiscoveredCase(Guid.NewGuid(), "Tests.Duration.Unknown", "new theory row");
        var expanded = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, cases.Append(newCase), 4, timings);
        Assert.Contains(expanded.Cases, row => row.Id == newCase.Id);
        Assert.Equal(cases.Length + 1, expanded.Cases.Length);
    }

    [Fact]
    public void ExclusiveLoadWeightBalancesSerialWorkWithoutChangingTheCatalogueOrTimings()
    {
        using var f = new Fixture();
        int[] costs = [3, 14, 7, 26, 4, 29, 14, 20, 3, 3, 5, 23];
        var exclusive = new HashSet<int> { 0, 3, 5, 8, 9, 10 };
        var cases = costs.Select((_, index) => new DiscoveredCase(Guid.NewGuid(), $"Tests.Duration.Method{index:00}", $"row {index}")).ToArray();
        var timings = cases.Select((row, index) => new MethodTiming(row.FullyQualifiedName, costs[index], 1)).ToArray();
        var profile = new ExecutionProfile(1, TimeSpan.TicksPerSecond, 4, [], [],
            cases.Where((_, index) => !exclusive.Contains(index)).Select(row => row.FullyQualifiedName).ToArray());
        var standard = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, cases, 4, timings, profile);
        var balanced = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, cases.Reverse(), 4,
            timings.Reverse().ToArray(), profile, weightExclusiveLoad: true);
        var predicted = timings.Select((row, index) => (row.FullyQualifiedName, Cost: row.AverageTicks * (exclusive.Contains(index) ? 2 : 1)))
            .ToDictionary(row => row.FullyQualifiedName, row => row.Cost, StringComparer.Ordinal);
        long Longest(TestPlan plan) => plan.Cases.GroupBy(row => row.Shard)
            .Max(shard => shard.Sum(row => predicted[row.FullyQualifiedName]));

        Assert.Equal(80, Longest(standard));
        Assert.Equal(58, Longest(balanced));
        Assert.Equal(standard.Timings, balanced.Timings);
        Assert.Equal(standard.Cases.Select(row => row with { Shard = 0 }), balanced.Cases.Select(row => row with { Shard = 0 }));
        Assert.Throws<InvalidDataException>(() => ShardPlan.Validate(balanced with { WeightExclusiveLoad = false }));
        var historical = JsonSerializer.Serialize(standard, ShardPlan.Json);
        Assert.DoesNotContain(nameof(TestPlan.WeightExclusiveLoad), historical, StringComparison.Ordinal);
        ShardPlan.Validate(JsonSerializer.Deserialize<TestPlan>(historical, ShardPlan.Json)!);
        ShardPlan.Validate(JsonSerializer.Deserialize<TestPlan>(JsonSerializer.Serialize(balanced, ShardPlan.Json), ShardPlan.Json)!);
    }

    [Fact]
    public void LaneBalancedPlanSpreadsSerialWorkWithTheSameCasesAndExecutionLanes()
    {
        using var f = new Fixture();
        var cases = Enumerable.Range(0, 12).Select(index => new DiscoveredCase(Guid.NewGuid(),
            $"Tests.Duration.Method{index / 2:00}", $"row {index}")).ToArray();
        var timings = cases.GroupBy(row => row.FullyQualifiedName).Select((group, index) =>
            new MethodTiming(group.Key, TimeSpan.FromSeconds(index switch { 0 or 1 => 20, _ => 8 }).Ticks, group.Count())).ToArray();
        var profile = new ExecutionProfile(1, TimeSpan.TicksPerSecond, 4, [], [],
            timings.Take(2).Select(row => row.FullyQualifiedName).ToArray());
        var legacy = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, cases, 4, timings, profile);
        var updatedProfile = profile with { SchemaVersion = ExecutionProfile.LaneBalancedVersion };
        var updated = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, cases, 4, timings, updatedProfile);

        Assert.Equal(2, legacy.Cases.Where(row => ExecutionScheduling.Lane(legacy, row.FullyQualifiedName) == "exclusive")
            .Select(row => row.Shard).Distinct().Count());
        Assert.Equal(4, updated.Cases.Where(row => ExecutionScheduling.Lane(updated, row.FullyQualifiedName) == "exclusive")
            .Select(row => row.Shard).Distinct().Count());
        Assert.Equal(legacy.Cases.Select(row => row.Id), updated.Cases.Select(row => row.Id));
        Assert.All(updated.Cases.GroupBy(row => row.FullyQualifiedName), group =>
        {
            Assert.Single(group.Select(row => row.Shard).Distinct());
            Assert.Equal(ExecutionScheduling.Lane(legacy, group.Key), ExecutionScheduling.Lane(updated, group.Key));
        });
        var reversed = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, cases.Reverse(), 4,
            timings.Reverse().ToArray(), updatedProfile);
        Assert.Equal(JsonSerializer.Serialize(updated), JsonSerializer.Serialize(reversed));
        ShardPlan.Validate(legacy);
        ShardPlan.Validate(updated);
    }

    [Fact]
    public void LaneBalancedPlanDoesNotLeaveRunnersEmptyWhenLanesContainFewMethods()
    {
        using var f = new Fixture();
        var cases = Enumerable.Range(0, 4).Select(index => new DiscoveredCase(Guid.NewGuid(),
            $"Tests.Duration.Method{index}", $"row {index}")).ToArray();
        var timings = cases.Select((row, index) => new MethodTiming(row.FullyQualifiedName,
            TimeSpan.FromMilliseconds(index == 0 ? 500 : 2000).Ticks, 1)).ToArray();
        var profile = new ExecutionProfile(ExecutionProfile.LaneBalancedVersion, TimeSpan.TicksPerSecond,
            4, [], [], [cases[0].FullyQualifiedName, cases[1].FullyQualifiedName]);

        var plan = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, cases, 4, timings, profile);

        Assert.Equal([0, 1, 2, 3], plan.Cases.Select(row => row.Shard).Distinct().Order().ToArray());
        ShardPlan.Validate(plan);
    }

    [Theory]
    [InlineData("negative")]
    [InlineData("zero")]
    [InlineData("no-cases")]
    [InlineData("duplicate")]
    [InlineData("filter-injection")]
    public void InvalidTimingProfileCannotChangeTheTestPlan(string scenario)
    {
        using var f = new Fixture();
        var row = new MethodTiming(f.Cases[0].FullyQualifiedName, 100, 2);
        var timings = scenario switch
        {
            "negative" => new[] { row with { AverageTicks = -1 } },
            "zero" => new[] { row with { AverageTicks = 0 } },
            "no-cases" => new[] { row with { Cases = 0 } },
            "duplicate" => new[] { row, row },
            "filter-injection" => new[] { row with { FullyQualifiedName = "Tests.Method|FullyQualifiedName~Other" } },
            _ => throw new ArgumentOutOfRangeException(nameof(scenario)),
        };
        Assert.Throws<InvalidDataException>(() => ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, f.Cases, 4, timings));
    }

    [Fact]
    public void TimingsRequireACompleteQualifiedRunAndPreserveAllCaseCounts()
    {
        using var f = new Fixture();
        f.WriteAll();
        var profile = TestTimings.FromQualifiedResults(f.Plan, f.ManifestHash, f.Root);
        Assert.Equal(f.Plan.Revision, profile.Revision);
        Assert.Equal(f.ManifestHash, profile.ManifestSha256);
        Assert.Equal(f.Cases.Length, profile.Methods.Sum(row => row.Cases));
        Assert.All(profile.Methods, row => Assert.Equal(TimeSpan.FromSeconds(0.5).Ticks, row.AverageTicks));
        var path = Path.Combine(f.Root, "shard-0", "results.trx");
        var document = XDocument.Load(path);
        document.Descendants(Fixture.Ns + "UnitTestResult").First().SetAttributeValue("outcome", "NotExecuted");
        document.Save(path);
        Assert.Throws<InvalidDataException>(() => TestTimings.FromQualifiedResults(f.Plan, f.ManifestHash, f.Root));
    }

    [Fact]
    public void TimingPlanQualifiesOnlyItsExactUnionAndRejectsAnAlteredAssignment()
    {
        using var f = new Fixture(weighted: true);
        f.WriteAll();
        Assert.Equal(f.Cases.Length, TrxVerifier.VerifyAll(f.Plan, f.ManifestHash, f.Root).Sum(row => row.Cases));
        var rows = f.Plan.Cases.ToArray();
        rows[0] = rows[0] with { Shard = (rows[0].Shard + 1) % 4 };
        Assert.Throws<InvalidDataException>(() => TrxVerifier.VerifyAll(f.Plan with { Cases = rows }, f.ManifestHash, f.Root));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("-00:00:01")]
    [InlineData("NaN")]
    public void MissingOrInvalidDurationCannotProduceATimingBaseline(string? duration)
    {
        using var f = new Fixture();
        f.WriteAll();
        var path = Path.Combine(f.Root, "shard-0", "results.trx");
        var document = XDocument.Load(path);
        document.Descendants(Fixture.Ns + "UnitTestResult").First().SetAttributeValue("duration", duration);
        document.Save(path);
        Assert.Throws<InvalidDataException>(() => TestTimings.FromQualifiedResults(f.Plan, f.ManifestHash, f.Root));
    }

    [Fact]
    public void PlanKeepsEveryTheoryRowWithItsMethodAndUsesFourNonemptyShards()
    {
        using var f = new Fixture();
        Assert.Equal(f.Cases.Select(row => row.Id).Order(), f.Plan.Cases.Select(row => row.Id).Order());
        Assert.All(f.Plan.Cases.GroupBy(row => row.FullyQualifiedName), group => Assert.Single(group.Select(row => row.Shard).Distinct()));
        Assert.Equal([0, 1, 2, 3], f.Plan.Cases.Select(row => row.Shard).Distinct().Order().ToArray());
    }

    [Theory]
    [InlineData(8)]
    [InlineData(12)]
    [InlineData(16)]
    public void FullUnionRequiresEveryShardAtTheRequestedWidth(int shardCount)
    {
        using var f = new Fixture(weighted: true, shardCount: shardCount);
        f.WriteAll();

        var qualified = TrxVerifier.VerifyAll(f.Plan, f.ManifestHash, f.Root);

        Assert.Equal(shardCount, qualified.Length);
        Assert.Equal(f.Cases.Length, qualified.Sum(shard => shard.Cases));
        Assert.All(f.Plan.Cases.GroupBy(row => row.FullyQualifiedName), group => Assert.Single(group.Select(row => row.Shard).Distinct()));
        Directory.Move(Path.Combine(f.Root, $"shard-{shardCount - 1}"), Path.Combine(f.Root, $"shard-{shardCount}"));
        Assert.Throws<InvalidDataException>(() => TrxVerifier.VerifyAll(f.Plan, f.ManifestHash, f.Root));
    }

    [Fact]
    public void ReversedDiscoveryProducesExactlyTheSameDeterministicManifest()
    {
        using var f = new Fixture();
        var reversed = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, f.Cases.Reverse(), 4);
        Assert.Equal(JsonSerializer.Serialize(f.Plan), JsonSerializer.Serialize(reversed));
    }

    [Fact]
    public void PreviouslyUnknownMethodIsIncludedWithoutAnAllowlist()
    {
        using var f = new Fixture();
        var added = new DiscoveredCase(Guid.NewGuid(), "Tests.NewClass.NewMethod", "Tests.NewClass.NewMethod");
        var plan = ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, f.Cases.Append(added), 4);
        Assert.Contains(plan.Cases, row => row.Id == added.Id);
        Assert.Equal(f.Cases.Length + 1, plan.Cases.Length);
    }

    [Theory]
    [InlineData("duplicate-id")]
    [InlineData("empty-id")]
    [InlineData("filter-injection")]
    [InlineData("empty-name")]
    public void InvalidDiscoveredIdentityCannotProduceAPlan(string scenario)
    {
        using var f = new Fixture();
        var rows = f.Cases.ToArray();
        rows[1] = scenario switch
        {
            "duplicate-id" => rows[1] with { Id = rows[0].Id },
            "empty-id" => rows[1] with { Id = Guid.Empty },
            "filter-injection" => rows[1] with { FullyQualifiedName = "Tests.Method|FullyQualifiedName~Other" },
            "empty-name" => rows[1] with { DisplayName = "" },
            _ => throw new ArgumentOutOfRangeException(nameof(scenario)),
        };
        Assert.Throws<InvalidDataException>(() => ShardPlan.Create(f.Plan.Revision, "tests.dll", f.Plan.Artifacts, rows, 4));
    }

    [Theory]
    [InlineData("revision")]
    [InlineData("outside-artifact")]
    [InlineData("absolute-artifact")]
    [InlineData("hash")]
    [InlineData("shard-count")]
    public void InvalidPlanBoundariesFailClosed(string scenario)
    {
        using var f = new Fixture();
        var revision = scenario == "revision" ? "main" : f.Plan.Revision;
        var path = scenario switch { "outside-artifact" => "../tests.dll", "absolute-artifact" => "/tests.dll", _ => "tests.dll" };
        var pins = new[] { new ArtifactPin(path, scenario == "hash" ? "short" : f.Plan.Artifacts[0].Sha256) };
        Assert.Throws<InvalidDataException>(() => ShardPlan.Create(revision, path, pins, f.Cases, scenario == "shard-count" ? 3 : 4));
    }

    [Fact]
    public void ManifestByteChangeDoesNotPassTheProducerHash()
    {
        using var f = new Fixture();
        File.AppendAllText(f.Manifest, " ");
        Assert.Throws<InvalidDataException>(() => ShardPlan.Read(f.Manifest, f.ManifestHash));
    }

    [Fact]
    public void ReplacedBinaryDoesNotPassArtifactVerification()
    {
        using var f = new Fixture();
        File.WriteAllText(Path.Combine(f.Root, "tests.dll"), "different assembly bytes");
        Assert.Throws<InvalidDataException>(() => ShardPlan.VerifyArtifacts(f.Plan, f.Manifest));
    }

    [Fact]
    public void MethodCannotBeSplitByAnEditedPlan()
    {
        using var f = new Fixture();
        var rows = f.Plan.Cases.ToArray();
        rows[0] = rows[0] with { Shard = (rows[0].Shard + 1) % 4 };
        Assert.Throws<InvalidDataException>(() => ShardPlan.Validate(f.Plan with { Cases = rows }));
    }

    [Fact]
    public void RunSettingsContainsAllAndOnlyAssignedMethods()
    {
        using var f = new Fixture();
        var file = Path.Combine(f.Root, "test.runsettings");
        ShardPlan.WriteRunSettings(file, f.Plan, 0);
        var xml = XDocument.Load(file);
        Assert.Equal(ShardPlan.Filter(f.Plan, 0), xml.Root!.Element("RunConfiguration")!.Element("TestCaseFilter")!.Value);
        Assert.Equal("true", xml.Root.Element("RunConfiguration")!.Element("TreatNoTestsAsError")!.Value);
        Assert.All(ShardPlan.Filter(f.Plan, 0).Split('|'), term =>
            Assert.Contains(f.Plan.Cases, row => row.Shard == 0 && term == "FullyQualifiedName=" + row.FullyQualifiedName));
    }

    [Theory]
    [InlineData("Xunit.CollectionAttribute")]
    [InlineData("Xunit.CollectionDefinitionAttribute")]
    [InlineData("Xunit.CollectionBehaviorAttribute")]
    public void UnsupportedExplicitCollectionMetadataIsRejected(string attribute)
        => Assert.True(AssemblyCatalog.IsUnsupportedCollectionAttribute(attribute));

    [Fact]
    public void AFactIsAllowedButAnUnexpandedTheoryIsRejected()
    {
        var row = new DiscoveredCase(Guid.NewGuid(), "Tests.Case.Method", "Tests.Case.Method");
        AssemblyCatalog.RequireEnumeratedTheories([row], new HashSet<string>());
        Assert.Throws<InvalidDataException>(() => AssemblyCatalog.RequireEnumeratedTheories([row], new HashSet<string> { row.FullyQualifiedName }));
        AssemblyCatalog.RequireEnumeratedTheories([row with { DisplayName = row.DisplayName + "(value: 1)" }], new HashSet<string> { row.FullyQualifiedName });
    }

    [Fact]
    public void FourSuccessfulShardsQualifyTheExactUnion()
    {
        using var f = new Fixture();
        f.WriteAll();
        var result = TrxVerifier.VerifyAll(f.Plan, f.ManifestHash, f.Root);
        Assert.Equal(4, result.Length);
        Assert.All(result, row => Assert.True(row.Qualified));
        Assert.Equal(f.Cases.Length, result.Sum(row => row.Cases));
    }

    [Fact]
    public void AnAdditionalShardDirectoryCannotBeSilentlyIgnored()
    {
        using var f = new Fixture();
        f.WriteAll();
        Directory.CreateDirectory(Path.Combine(f.Root, "shard-4"));
        Assert.Throws<InvalidDataException>(() => TrxVerifier.VerifyAll(f.Plan, f.ManifestHash, f.Root));
    }

    [Theory]
    [InlineData("missing-protected-settings")]
    [InlineData("missing-provider-case")]
    [InlineData("extra-provider-case")]
    public void RestoredGateRequiresItsExactFiveManifestCases(string scenario)
    {
        using var f = new Fixture();
        var cases = RestoredRows().ToList();
        if (scenario == "missing-protected-settings") cases.RemoveAt(0);
        if (scenario == "missing-provider-case") cases.RemoveAt(1);
        if (scenario == "extra-provider-case") cases.Add(cases[1] with { Id = Guid.NewGuid() });
        Assert.Throws<InvalidDataException>(() => TrxVerifier.RestoredCases(f.Plan with { Cases = cases.ToArray() }));
    }

    [Fact]
    public void RestoredGateSelectsOnlyItsManifestCasesAndHonorsNativeExit()
    {
        using var f = new Fixture();
        var expected = RestoredRows();
        var plan = f.Plan with { Cases = f.Plan.Cases.Concat(expected).ToArray() };
        Assert.Equal(expected, TrxVerifier.RestoredCases(plan));
        Assert.Throws<InvalidDataException>(() => TrxVerifier.VerifyRestored(plan, f.ManifestHash, f.Root, 1));
    }

    [Theory]
    [InlineData("missing-row")]
    [InlineData("extra-row")]
    [InlineData("duplicate-row")]
    [InlineData("wrong-display")]
    [InlineData("wrong-method")]
    [InlineData("skipped")]
    [InlineData("failed")]
    [InlineData("counter")]
    [InlineData("incomplete-summary")]
    [InlineData("fixture-error")]
    [InlineData("passed-with-error-info")]
    [InlineData("wrong-revision")]
    [InlineData("wrong-manifest")]
    [InlineData("wrong-binary")]
    [InlineData("native-exit")]
    [InlineData("missing-trx")]
    [InlineData("truncated-trx")]
    [InlineData("dtd")]
    public void IncompleteOrAlteredShardCannotQualify(string scenario)
    {
        using var f = new Fixture();
        f.WriteAll();
        var directory = Path.Combine(f.Root, "shard-0");
        var file = Path.Combine(directory, "results.trx");
        var document = XDocument.Load(file);
        var ns = Fixture.Ns;
        var first = document.Root!.Element(ns + "Results")!.Elements().First();
        if (scenario == "missing-row") first.Remove();
        if (scenario == "extra-row") first.SetAttributeValue("testId", Guid.NewGuid());
        if (scenario == "duplicate-row") document.Root.Element(ns + "Results")!.Add(new XElement(first));
        if (scenario == "wrong-display") first.SetAttributeValue("testName", "different test");
        if (scenario == "wrong-method") document.Descendants(ns + "TestMethod").First().SetAttributeValue("name", "DifferentMethod");
        if (scenario == "skipped") first.SetAttributeValue("outcome", "NotExecuted");
        if (scenario == "failed") first.SetAttributeValue("outcome", "Failed");
        if (scenario == "counter") document.Descendants(ns + "Counters").Single().SetAttributeValue("total", 999);
        if (scenario == "incomplete-summary") document.Root.Element(ns + "ResultSummary")!.Remove();
        if (scenario == "fixture-error") document.Root.Element(ns + "ResultSummary")!.Add(new XElement(ns + "RunInfos", new XElement(ns + "RunInfo", new XAttribute("outcome", "Error"))));
        if (scenario == "passed-with-error-info") first.Add(new XElement(ns + "Output", new XElement(ns + "ErrorInfo", new XElement(ns + "Message", "synthetic error"))));
        document.Save(file);
        var runPath = Path.Combine(directory, "run.json");
        var run = JsonSerializer.Deserialize<ShardRun>(File.ReadAllText(runPath))!;
        run = scenario switch
        {
            "wrong-revision" => run with { Revision = new string('b', 40) },
            "wrong-manifest" => run with { ManifestSha256 = new string('0', 64) },
            "wrong-binary" => run with { AssemblySha256 = new string('0', 64) },
            "native-exit" => run with { ExitCode = 1 },
            _ => run,
        };
        File.WriteAllText(runPath, JsonSerializer.Serialize(run));
        if (scenario == "missing-trx") File.Delete(file);
        if (scenario == "truncated-trx") File.WriteAllText(file, "<TestRun");
        if (scenario == "dtd") File.WriteAllText(file, "<!DOCTYPE TestRun [<!ENTITY secret SYSTEM 'file:///not-readable'>]><TestRun>&secret;</TestRun>");
        Assert.ThrowsAny<Exception>(() => TrxVerifier.VerifyAll(f.Plan, f.ManifestHash, f.Root));
    }

    private static PlannedCase[] RestoredRows()
        => Enumerable.Range(0, 5).Select(index =>
        {
            var method = index == 0
                ? "PayPlanner.Api.Tests.DatabaseBackupServiceS3Tests.RestoredFullModelQualifiesProtectedSettingsWithCopiedKeysWithoutSourceRing"
                : "PayPlanner.Api.Tests.DatabaseRestoreDrillEndToEndPostgreSqlTests.FullModelBackupRestoresReadableManagedGenerationsWithoutSource";
            return new PlannedCase(Guid.NewGuid(), method, method + " case " + index, index % 4);
        }).ToArray();

    private sealed class Fixture : IDisposable
    {
        public static readonly XNamespace Ns = "http://microsoft.com/schemas/VisualStudio/TeamTest/2010";
        public string Root { get; } = Path.Combine(Path.GetTempPath(), "pp-shard-coverage-" + Guid.NewGuid().ToString("N"));
        public string Manifest => Path.Combine(Root, "test-plan.json");
        public DiscoveredCase[] Cases { get; }
        public TestPlan Plan { get; }
        public string ManifestHash { get; }

        public Fixture(bool weighted = false, int shardCount = 4)
        {
            Directory.CreateDirectory(Root);
            var assembly = Path.Combine(Root, "tests.dll");
            File.WriteAllText(assembly, "owned synthetic artifact");
            Cases = Enumerable.Range(0, shardCount * 2).Select(index =>
            {
                var method = "Tests.Class.Method" + (index / 2);
                return new DiscoveredCase(Guid.NewGuid(), method, method + "(value: " + index + ")");
            }).ToArray();
            var timings = weighted ? Cases.GroupBy(row => row.FullyQualifiedName).Select((group, index) => new MethodTiming(group.Key, (index + 1) * 100, group.Count())).ToArray() : null;
            Plan = ShardPlan.Create(new string('a', 40), "tests.dll", [new("tests.dll", ShardPlan.HashFile(assembly))], Cases, shardCount, timings);
            File.WriteAllText(Manifest, JsonSerializer.Serialize(Plan));
            ManifestHash = ShardPlan.HashFile(Manifest);
        }

        public void WriteAll()
        {
            for (var shard = 0; shard < Plan.ShardCount; shard++)
            {
                var directory = Path.Combine(Root, $"shard-{shard}");
                Directory.CreateDirectory(directory);
                var cases = Plan.Cases.Where(row => row.Shard == shard).ToArray();
                var now = DateTime.UtcNow;
                File.WriteAllText(Path.Combine(directory, "run.json"), JsonSerializer.Serialize(new ShardRun(1, Plan.Revision, ManifestHash, shard, Plan.Artifacts[0].Sha256, now, now, 0, null)));
                var counters = new XElement(Ns + "Counters", new XAttribute("total", cases.Length), new XAttribute("executed", cases.Length), new XAttribute("passed", cases.Length));
                foreach (var name in new[] { "failed", "error", "timeout", "aborted", "inconclusive", "passedButRunAborted", "notRunnable", "notExecuted", "disconnected", "warning", "inProgress", "pending" }) counters.Add(new XAttribute(name, 0));
                new XDocument(new XElement(Ns + "TestRun",
                    new XElement(Ns + "Results", cases.Select(row => new XElement(Ns + "UnitTestResult", new XAttribute("testId", row.Id), new XAttribute("executionId", Guid.NewGuid()), new XAttribute("testName", row.DisplayName), new XAttribute("duration", "00:00:00.5000000"), new XAttribute("outcome", "Passed")))),
                    new XElement(Ns + "TestDefinitions", cases.Select(row => new XElement(Ns + "UnitTest", new XAttribute("id", row.Id), new XAttribute("name", row.DisplayName),
                        new XElement(Ns + "TestMethod", new XAttribute("className", row.FullyQualifiedName[..row.FullyQualifiedName.LastIndexOf('.')]), new XAttribute("name", row.FullyQualifiedName[(row.FullyQualifiedName.LastIndexOf('.') + 1)..]))))),
                    new XElement(Ns + "ResultSummary", new XAttribute("outcome", "Completed"), counters)))
                    .Save(Path.Combine(directory, "results.trx"));
            }
        }

        public void Dispose()
        {
            foreach (var directory in Directory.GetDirectories(Root))
            {
                foreach (var file in Directory.GetFiles(directory)) File.Delete(file);
                Directory.Delete(directory, recursive: false);
            }
            foreach (var file in Directory.GetFiles(Root)) File.Delete(file);
            Directory.Delete(Root, recursive: false);
        }
    }
}
