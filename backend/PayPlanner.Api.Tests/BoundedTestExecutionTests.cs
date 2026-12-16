using System.Text.Json;
using System.Xml.Linq;
using PayPlanner.TestShards;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class BoundedTestExecutionTests
{
    [Fact]
    public async Task ExitedChildWithInheritedStdoutHandleFailsInsteadOfHanging()
    {
        var stdout = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var drain = OwnedOutputDrain.WaitAsync(Task.CompletedTask,
            stdout.Task, Task.CompletedTask,
            () => throw new InvalidOperationException("An exited child must not be stopped again."),
            TimeSpan.FromMilliseconds(30));
        await Assert.ThrowsAsync<TimeoutException>(() => drain.WaitAsync(TimeSpan.FromSeconds(5)));
        Assert.True(drain.IsFaulted, "The outer observation bound cannot substitute for the drain failure.");
        Assert.False(stdout.Task.IsCompleted);
        stdout.SetResult();
    }

    [Fact]
    public async Task ClosedStdoutDoesNotHideAnInheritedStderrHandle()
    {
        var stderr = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var drain = OwnedOutputDrain.WaitAsync(Task.CompletedTask,
            Task.CompletedTask, stderr.Task,
            () => throw new InvalidOperationException("An exited child must not be stopped again."),
            TimeSpan.FromMilliseconds(30));
        await Assert.ThrowsAsync<TimeoutException>(() => drain.WaitAsync(TimeSpan.FromSeconds(5)));
        Assert.True(drain.IsFaulted, "The outer observation bound cannot substitute for the drain failure.");
        Assert.False(stderr.Task.IsCompleted);
        stderr.SetResult();
    }

    [Fact]
    public async Task OutputCloseBoundStartsOnlyAfterTheChildExits()
    {
        var exited = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var stdout = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var drain = OwnedOutputDrain.WaitAsync(exited.Task, stdout.Task, Task.CompletedTask,
            () => throw new InvalidOperationException("A healthy owned child must not be stopped."),
            TimeSpan.FromMilliseconds(30));
        await Task.Delay(60);
        Assert.False(drain.IsCompleted);
        stdout.SetResult();
        exited.SetResult();
        await drain.WaitAsync(TimeSpan.FromSeconds(5));
    }

    [Fact]
    public async Task FailedOutputSinkStopsOnlyItsOwnedProcessAndDrainsBothPipes()
    {
        var exited = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var stdout = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var stderr = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var stops = 0;
        var drain = OwnedOutputDrain.WaitAsync(exited.Task, stdout.Task, stderr.Task, () =>
        {
            stops++;
            exited.SetResult();
            stderr.SetResult();
        });
        stdout.SetException(new IOException("The owned log sink is full."));
        await Assert.ThrowsAsync<IOException>(() => drain.WaitAsync(TimeSpan.FromSeconds(5)));
        Assert.Equal(1, stops);
        Assert.True(exited.Task.IsCompletedSuccessfully);
        Assert.True(stderr.Task.IsCompletedSuccessfully);
    }

    [Fact]
    public async Task NormalOutputCompletionWaitsForTheChildWithoutTerminatingIt()
    {
        var exited = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var drain = OwnedOutputDrain.WaitAsync(exited.Task, Task.CompletedTask, Task.CompletedTask,
            () => throw new InvalidOperationException("A healthy owned child must not be stopped."));
        Assert.False(drain.IsCompleted);
        exited.SetResult();
        await drain.WaitAsync(TimeSpan.FromSeconds(5));
    }

    [Fact]
    public void LanesKeepTheExactDisjointCatalogAndNeverSplitTheoryRows()
    {
        using var fixture = new Fixture();
        var all = Enumerable.Range(0, 4).SelectMany(shard => ExecutionScheduling.Batches(fixture.Plan, shard)).ToArray();
        Assert.Equal(fixture.Plan.Cases.Select(row => row.Id).Order(), all.SelectMany(batch => batch.Cases).Select(row => row.Id).Order());
        Assert.All(all.SelectMany(batch => batch.Cases.Select(row => (row, batch))).GroupBy(pair => pair.row.FullyQualifiedName),
            group => Assert.Single(group.Select(pair => (pair.row.Shard, pair.batch.Id)).Distinct()));
        for (var shard = 0; shard < 4; shard++)
        {
            var fast = ExecutionScheduling.Batches(fixture.Plan, shard, "fast").SelectMany(batch => batch.Cases).Select(row => row.Id).ToHashSet();
            var heavy = ExecutionScheduling.Batches(fixture.Plan, shard, "heavy").SelectMany(batch => batch.Cases).Select(row => row.Id).ToHashSet();
            Assert.Empty(fast.Intersect(heavy));
            Assert.Equal(fixture.Plan.Cases.Count(row => row.Shard == shard), fast.Union(heavy).Count());
            var exclusive = ExecutionScheduling.Batches(fixture.Plan, shard).Where(batch => batch.Lane == "exclusive").ToArray();
            var exclusiveMethods = fixture.Plan.Cases.Where(row => row.Shard == shard)
                .Select(row => row.FullyQualifiedName).Distinct().Count(method => ExecutionScheduling.Lane(fixture.Plan, method) == "exclusive");
            Assert.Equal(Math.Min(4, exclusiveMethods), exclusive.Length);
            Assert.Equal(Enumerable.Range(0, exclusive.Length).Select(index => $"exclusive-{index}"), exclusive.Select(batch => batch.Id));
        }
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(4)]
    public void ExclusivePartsRemainBoundedAndCoverEveryCaseOnceEvenWithOneRequestedPartition(int partitions)
    {
        using var fixture = new Fixture(allExclusive: true, partitions: partitions);
        var batches = Enumerable.Range(0, 4)
            .SelectMany(shard => ExecutionScheduling.Batches(fixture.Plan, shard, batchCount: partitions)).ToArray();
        Assert.Equal(fixture.Plan.Cases.Select(row => row.Id).Order(), batches.SelectMany(batch => batch.Cases).Select(row => row.Id).Order());
        Assert.All(batches, batch => { Assert.Equal("exclusive", batch.Lane); Assert.NotEmpty(batch.Cases); });
        for (var shard = 0; shard < 4; shard++)
        {
            var parts = batches.Where(batch => batch.Cases[0].Shard == shard).ToArray();
            Assert.Equal(Enumerable.Range(0, 4).Select(index => $"exclusive-{index}"), parts.Select(batch => batch.Id));
            Assert.All(parts.SelectMany(batch => batch.Cases.Select(row => (row, batch))).GroupBy(pair => pair.row.FullyQualifiedName),
                group => Assert.Single(group.Select(pair => pair.batch.Id).Distinct()));
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void EarlierExclusivePartsCannotQualifyAMissingOrFailedFinalPart(bool failed)
    {
        using var fixture = new Fixture(allExclusive: true);
        var directory = fixture.WriteBatches(0, "all");
        var last = Path.Combine(directory, "batches", "exclusive-3");
        if (failed)
        {
            var path = Path.Combine(last, "run.json");
            var invocation = JsonSerializer.Deserialize<BatchRun>(File.ReadAllText(path))!;
            File.WriteAllText(path, JsonSerializer.Serialize(invocation with { ExitCode = 1 }));
        }
        else
        {
            var path = Path.Combine(last, "results.trx");
            var document = XDocument.Load(path);
            document.Descendants(Fixture.Ns + "UnitTestResult").First().Remove();
            document.Save(path);
        }
        var destination = Path.Combine(directory, "results.trx");
        Assert.Throws<InvalidDataException>(() => BatchResults.Merge(fixture.Plan, fixture.Hash, 0, directory, "all", destination, 4));
        Assert.False(File.Exists(destination));
    }

    [Fact]
    public void ReviewedBankTheorySplitsWithoutSeparatingCaseInsensitiveNames()
        => AssertReviewedSplit(ExecutionScheduling.SplitBankScopeTheory, 1);

    [Fact]
    public void ReviewedFinancialTheorySplitsWithoutSeparatingCaseInsensitiveNames()
        => AssertReviewedSplit(ExecutionScheduling.SplitFinancialTheory, ExecutionProfile.FinancialRowsVersion);

    [Fact]
    public void ReviewedGeneratedTheorySplitsWithoutSeparatingCaseInsensitiveNames()
        => AssertReviewedSplit(ExecutionScheduling.SplitGeneratedTheory, ExecutionProfile.GeneratedRowsVersion);

    private static void AssertReviewedSplit(string method, int version)
    {
        using var fixture = new Fixture();
        var names = new[] { "bank A", "BANK a", "bank B", "bank C", "bank D", "bank E" };
        var cases = names.Select(name => new PlannedCase(Guid.NewGuid(), method, name, 0)).ToArray();
        var profile = fixture.Plan.Execution! with { SchemaVersion = version, ReviewedMethods = [method] };
        var plan = fixture.Plan with
        {
            Cases = cases,
            Execution = profile,
            Timings = [new MethodTiming(method, 2 * TimeSpan.TicksPerSecond, cases.Length)]
        };
        var batches = ExecutionScheduling.Batches(plan, 0, batchCount: 2);
        Assert.Equal(cases.Select(row => row.Id).Order(), batches.SelectMany(batch => batch.Cases).Select(row => row.Id).Order());
        Assert.Equal(2, batches.Length);
        Assert.Single(batches, batch => batch.Cases.Any(row => row.DisplayName == "bank A")
            && batch.Cases.Any(row => row.DisplayName == "BANK a"));
        var excluded = plan with { Execution = profile with { ExclusiveMethods = [method] } };
        Assert.Single(ExecutionScheduling.Batches(excluded, 0));
        Assert.Equal("exclusive", ExecutionScheduling.Batches(excluded, 0)[0].Lane);
        var unreviewed = plan with { Execution = profile with { ReviewedMethods = [] } };
        Assert.Single(ExecutionScheduling.Batches(unreviewed, 0));
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(4)]
    public void FinancialRowsStayInOneShardWithExactDisjointFiltersAndLegacyReplay(int workers)
    {
        const string method = ExecutionScheduling.SplitFinancialTheory;
        var cases = Enumerable.Range(0, 39).Select(i => new DiscoveredCase(Guid.NewGuid(), method,
            $"{method}(kind: \"act\", failure: \"failure-{i}\", postgres: {i < 12})")).ToArray();
        AssertRowSchedule(workers, cases, method, ExecutionProfile.FinancialRowsVersion);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(4)]
    public void GeneratedRowsStayInOneShardWithExactDisjointFiltersAndLegacyReplay(int workers)
    {
        const string method = ExecutionScheduling.SplitGeneratedTheory;
        var cases = Enumerable.Range(0, 24).Select(i => new DiscoveredCase(Guid.NewGuid(), method,
            $"{method}(workOrder: {i % 2 == 0}, failure: \"failure-{i / 2:D2}\", postgres: {i % 3 == 0})")).ToArray();
        AssertRowSchedule(workers, cases, method, ExecutionProfile.GeneratedRowsVersion);
    }

    private static void AssertRowSchedule(int workers, DiscoveredCase[] cases, string method, int firstVersion)
    {
        using var fixture = new Fixture();
        var extra = Enumerable.Range(0, 3).Select(i => new DiscoveredCase(Guid.NewGuid(), $"Tests.Other.Check{i}", $"other {i}"));
        var discovery = cases.Concat(extra).ToArray();
        var profile = ExecutionProfile.Bounded();
        TestPlan Create(ExecutionProfile policy, bool reverse = false) => ShardPlan.Create(fixture.Plan.Revision,
            fixture.Plan.AssemblyPath, fixture.Plan.Artifacts, reverse ? discovery.Reverse() : discovery, 4,
            [new MethodTiming(method, 30 * TimeSpan.TicksPerSecond, cases.Length)], policy, weightExclusiveLoad: true);
        var plan = Create(profile);
        ShardPlan.Validate(plan);
        var shard = Assert.Single(plan.Cases.Where(c => c.FullyQualifiedName == method).Select(c => c.Shard).Distinct());
        Assert.Equal($"FullyQualifiedName={method}", ShardPlan.Filter(plan, shard));
        var batches = ExecutionScheduling.Batches(plan, shard, batchCount: workers);
        Assert.Equal(workers, batches.Length);
        Assert.Equal(cases.Select(c => c.Id).Order(), batches.SelectMany(b => b.Cases).Select(c => c.Id).Order());
        Assert.Equal(JsonSerializer.Serialize(batches), JsonSerializer.Serialize(
            ExecutionScheduling.Batches(Create(profile, true), shard, batchCount: workers)));
        foreach (var batch in batches)
        {
            Assert.Equal("heavy", batch.Lane);
            Assert.InRange(batch.Cases.Length, cases.Length / workers, (cases.Length + workers - 1) / workers);
            if (method == ExecutionScheduling.SplitGeneratedTheory)
                Assert.Equal(8 / workers, batch.Cases.Count(c => c.DisplayName.EndsWith(", postgres: True)", StringComparison.Ordinal)));
            var path = Path.Combine(fixture.Root, batch.Id + ".runsettings");
            ShardPlan.WriteRunSettings(path, batch.Cases, profile);
            var filter = XDocument.Load(path).Root!.Element("RunConfiguration")!.Element("TestCaseFilter")!.Value;
            var expected = batch.Cases.Select(c => c.DisplayName).Order(StringComparer.Ordinal)
                .Select(name => $"(FullyQualifiedName={method}&DisplayName={name.Replace("(", @"\(").Replace(")", @"\)")})");
            Assert.Equal(expected, filter.Split('|'));
        }

        foreach (var policy in Enumerable.Range(1, firstVersion - 1).Select(version => profile with { SchemaVersion = version })
            .Append(profile with { ExclusiveMethods = [method] }).Append(profile with { ReviewedMethods = [] }))
        {
            var replay = Create(policy);
            ShardPlan.Validate(replay);
            var single = Assert.Single(ExecutionScheduling.Batches(replay, shard, batchCount: workers));
            Assert.Equal(cases.Length, single.Cases.Length);
            Assert.Equal(policy.SchemaVersion < firstVersion ? "heavy" : "exclusive", single.Lane);
        }
    }

    [Fact]
    public void BankRowFilterEscapesOperatorsAndKeepsOtherMethodsWhole()
    {
        using var fixture = new Fixture();
        var method = ExecutionScheduling.SplitBankScopeTheory;
        var name = @"row (a)&b|c=d!e~f\g";
        var path = Path.Combine(fixture.Root, "bank.runsettings");
        ShardPlan.WriteRunSettings(path, [new(Guid.NewGuid(), method, name, 0),
            new(Guid.NewGuid(), "Tests.Case.Other", "ignored", 0)], fixture.Plan.Execution!);
        var filter = XDocument.Load(path).Root!.Element("RunConfiguration")!.Element("TestCaseFilter")!.Value;
        Assert.Contains(@"DisplayName=row \(a\)\&b\|c\=d\!e\~f\\g", filter);
        Assert.Contains("FullyQualifiedName=Tests.Case.Other", filter);
    }

    [Fact]
    public void UnknownMethodsRemainExclusiveEvenWhenCachedTimingsCallThemFast()
    {
        using var fixture = new Fixture();
        Assert.Equal("exclusive", ExecutionScheduling.Lane(fixture.Plan, "Tests.Case.Method31"));
        Assert.Equal("exclusive", ExecutionScheduling.Lane(fixture.Plan, "Tests.Case.Method0"));
        Assert.Equal("fast", ExecutionScheduling.Lane(fixture.Plan, "Tests.Case.Method2"));
        Assert.Equal("heavy", ExecutionScheduling.Lane(fixture.Plan, "Tests.Case.Method1"));
        var withoutTiming = fixture.Plan with { Timings = fixture.Plan.Timings!.Where(row => row.FullyQualifiedName != "Tests.Case.Method2").ToArray() };
        Assert.Equal("heavy", ExecutionScheduling.Lane(withoutTiming, "Tests.Case.Method2"));
        var threshold = fixture.Plan with
        {
            Timings = fixture.Plan.Timings!
                .Select(row => row.FullyQualifiedName == "Tests.Case.Method2" ? row with { AverageTicks = TimeSpan.TicksPerSecond } : row)
                .ToArray(),
        };
        Assert.Equal("heavy", ExecutionScheduling.Lane(threshold, "Tests.Case.Method2"));
        var exclusiveClass = fixture.Plan with { Execution = fixture.Plan.Execution! with { ExclusiveClasses = ["Tests.Case"] } };
        Assert.All(exclusiveClass.Cases, row => Assert.Equal("exclusive", ExecutionScheduling.Lane(exclusiveClass, row.FullyQualifiedName)));
    }

    [Fact]
    public void ReversedDiscoveryAndTimingsProduceTheSameBoundedBatches()
    {
        using var fixture = new Fixture();
        var reversed = ShardPlan.Create(fixture.Plan.Revision, fixture.Plan.AssemblyPath, fixture.Plan.Artifacts,
            fixture.Plan.Cases.Reverse().Select(row => new DiscoveredCase(row.Id, row.FullyQualifiedName, row.DisplayName)),
            4, fixture.Plan.Timings!.Reverse().ToArray(), fixture.Plan.Execution);
        for (var shard = 0; shard < 4; shard++)
            Assert.Equal(JsonSerializer.Serialize(ExecutionScheduling.Batches(fixture.Plan, shard)), JsonSerializer.Serialize(ExecutionScheduling.Batches(reversed, shard)));
    }

    [Theory]
    [InlineData("schema")]
    [InlineData("threshold")]
    [InlineData("batch-count")]
    [InlineData("duplicate")]
    [InlineData("injection")]
    [InlineData("unsorted")]
    public void InvalidExecutionPolicyFailsClosed(string scenario)
    {
        using var fixture = new Fixture();
        var profile = fixture.Plan.Execution!;
        profile = scenario switch
        {
            "schema" => profile with { SchemaVersion = 2 },
            "threshold" => profile with { FastThresholdTicks = 0 },
            "batch-count" => profile with { BatchCount = 0 },
            "duplicate" => profile with { ExclusiveMethods = ["Tests.Case.Method0", "Tests.Case.Method0"] },
            "injection" => profile with { ReviewedMethods = ["Tests.Case.Method|FullyQualifiedName~Other"] },
            _ => profile with { ReviewedMethods = ["Tests.Case.Z", "Tests.Case.A"] },
        };
        Assert.Throws<InvalidDataException>(() => ShardPlan.Validate(fixture.Plan with { Execution = profile }));
    }

    [Theory]
    [InlineData("auto", 12, 8, 4)]
    [InlineData("4", 12, 8, 4)]
    [InlineData("auto", 12, 4, 2)]
    [InlineData("auto", 8, 4, 2)]
    [InlineData("auto", 7, 8, 1)]
    [InlineData("4", 2, 8, 1)]
    [InlineData("2", 16, 8, 2)]
    [InlineData("1", 16, 8, 1)]
    public void WorkerBudgetUsesAvailableMemoryAndActualHostProcessors(string requested, int gib, int processors, int expected)
        => Assert.Equal(expected, ExecutionScheduling.WorkerBudget(requested, (ulong)gib * Fixture.Gib, processors));

    [Theory]
    [InlineData("auto", 6, 2)]
    [InlineData("auto", 8, 4)]
    [InlineData("auto", 2, 1)]
    [InlineData("1", 8, 1)]
    [InlineData("2", 8, 2)]
    [InlineData("4", 6, 2)]
    public void PartitionCapacityRespectsUserAndProcessorLimitsWithoutReservingMemory(string requested, int processors, int expected)
        => Assert.Equal(expected, ExecutionScheduling.PartitionCapacity(requested, processors));

    [Fact]
    public void MemoryAndConcurrencyBoundariesDoNotStartUnbudgetedWorkers()
    {
        Assert.Throws<InvalidDataException>(() => ExecutionScheduling.WorkerBudget("auto", Fixture.Gib - 1, 8));
        Assert.Throws<InvalidDataException>(() => ExecutionScheduling.WorkerBudget("3", 20 * Fixture.Gib, 8));
        Assert.Throws<InvalidDataException>(() => ExecutionScheduling.WorkerBudget("auto", 20 * Fixture.Gib, 0));
        Assert.Throws<InvalidDataException>(() => ExecutionScheduling.PartitionCapacity("3", 8));
        Assert.Throws<InvalidDataException>(() => ExecutionScheduling.PartitionCapacity("auto", 0));
        Assert.Equal(2, ExecutionScheduling.WorkerBudget("auto", 12 * Fixture.Gib - 1, 8));
        Assert.Equal(1, ExecutionScheduling.WorkerBudget("auto", 8 * Fixture.Gib - 1, 8));
        Assert.False(ExecutionScheduling.CanLaunchAdditional(0, 4, Fixture.Gib));
        Assert.False(ExecutionScheduling.CanLaunchAdditional(0, 4, Fixture.Gib - 1));
        Assert.True(ExecutionScheduling.CanLaunchAdditional(0, 4, 6 * Fixture.Gib));
        Assert.False(ExecutionScheduling.CanLaunchAdditional(0, 4, 6 * Fixture.Gib - 1));
        Assert.True(ExecutionScheduling.CanLaunchAdditional(0, 4, 7 * Fixture.Gib, "exclusive"));
        Assert.True(ExecutionScheduling.CanLaunchAdditional(0, 4, 6 * Fixture.Gib, "exclusive"));
        Assert.False(ExecutionScheduling.CanLaunchAdditional(0, 4, 6 * Fixture.Gib - 1, "exclusive"));
        Assert.False(ExecutionScheduling.CanLaunchAdditional(1, 4, 20 * Fixture.Gib, "exclusive"));
        Assert.Throws<InvalidDataException>(() => ExecutionScheduling.CanLaunchAdditional(0, 1, 20 * Fixture.Gib, "unknown"));
        Assert.True(ExecutionScheduling.CanLaunchAdditional(1, 4, 6 * Fixture.Gib));
        Assert.False(ExecutionScheduling.CanLaunchAdditional(1, 4, 6 * Fixture.Gib - 1));
        Assert.False(ExecutionScheduling.CanLaunchAdditional(4, 4, 100 * Fixture.Gib));
        foreach (var lane in new[] { "fast", "heavy", "exclusive" })
        {
            var environment = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase)
            {
                ["DOTNET_GCHeapHardLimit"] = "200000000",
                ["DOTNET_GCHeapHardLimitPercent"] = "80",
                ["COMPlus_GCHeapHardLimitSOH"] = "180000000",
                ["COMPlus_GCHeapHardLimitLOHPercent"] = "90",
                ["Email__Enabled"] = "true",
                ["BackgroundServices__Enabled"] = "true",
                ["DOTNET_PROCESSOR_COUNT"] = "16",
                ["KEEP_EXISTING_SETTING"] = "unchanged",
            };
            ExecutionScheduling.ConfigureWorkerEnvironment(environment, lane);
            Assert.Equal(lane == "exclusive" ? "C0000000" : "80000000", environment["DOTNET_GCHeapHardLimit"]);
            Assert.Single(environment.Keys, key => key.Contains("GCHeapHardLimit", StringComparison.OrdinalIgnoreCase));
            Assert.Equal("2", environment["DOTNET_PROCESSOR_COUNT"]);
            Assert.Equal("false", environment["Email__Enabled"]);
            Assert.Equal("false", environment["BackgroundServices__Enabled"]);
            Assert.Equal("unchanged", environment["KEEP_EXISTING_SETTING"]);
        }
        Assert.Throws<InvalidDataException>(() => ExecutionScheduling.ConfigureWorkerEnvironment(new Dictionary<string, string?>(), "unknown"));
    }

    [Theory]
    [InlineData(6, 0, "80000000")]
    [InlineData(7, -1, "80000000")]
    [InlineData(7, 0, "C0000000")]
    [InlineData(20, 0, "C0000000")]
    public void ExclusiveHeapPreservesTheReserveAndPrefersTheLargerProfile(int gib, int offset, string expected)
    {
        var environment = new Dictionary<string, string?>();
        var available = (ulong)((long)gib * (long)Fixture.Gib + offset);
        ExecutionScheduling.ConfigureWorkerEnvironment(environment, "exclusive", available);
        Assert.Equal(expected, environment["DOTNET_GCHeapHardLimit"]);
        Assert.Equal("2", environment["DOTNET_PROCESSOR_COUNT"]);
        Assert.Equal("false", environment["Email__Enabled"]);
        Assert.Equal("false", environment["BackgroundServices__Enabled"]);
        Assert.False(ExecutionScheduling.CanLaunchAdditional(1, 4, available, "exclusive"));
    }

    [Theory]
    [InlineData("fast")]
    [InlineData("heavy")]
    [InlineData("exclusive")]
    public void ALastMomentMemoryDropCannotConfigureAnUnbudgetedHost(string lane)
    {
        var environment = new Dictionary<string, string?> { ["KEEP_EXISTING_SETTING"] = "unchanged" };
        Assert.Throws<InvalidDataException>(() => ExecutionScheduling.ConfigureWorkerEnvironment(environment, lane, 6 * Fixture.Gib - 1));
        Assert.Single(environment);
        Assert.Equal("unchanged", environment["KEEP_EXISTING_SETTING"]);
    }

    [Theory]
    [InlineData("fast", 3072, "60000000")]
    [InlineData("heavy", 3584, "80000000")]
    [InlineData("exclusive", 3072, "60000000")]
    [InlineData("exclusive", 3584, "80000000")]
    [InlineData("exclusive", 4608, "C0000000")]
    [InlineData("exclusive", 7168, "C0000000")]
    public void ExplicitSerialProfileKeepsHeapAndChildReserveBounded(string lane, int availableMiB, string expected)
    {
        var available = (ulong)availableMiB * 1024 * 1024;
        Assert.True(ExecutionScheduling.CanLaunchAdditional(0, 1, available, lane, serialMemoryProfile: true));
        Assert.False(ExecutionScheduling.CanLaunchAdditional(1, 1, available, lane, serialMemoryProfile: true));
        var environment = new Dictionary<string, string?> { ["DOTNET_GCHeapHardLimitPercent"] = "95" };
        ExecutionScheduling.ConfigureWorkerEnvironment(environment, lane, available, serialMemoryProfile: true);
        Assert.Equal(expected, environment["DOTNET_GCHeapHardLimit"]);
        Assert.Single(environment.Keys, key => key.Contains("GCHeapHardLimit", StringComparison.OrdinalIgnoreCase));
        Assert.Equal("2", environment["DOTNET_PROCESSOR_COUNT"]);
        Assert.Equal("false", environment["Email__Enabled"]);
        Assert.Equal("false", environment["BackgroundServices__Enabled"]);
        var heap = Convert.ToUInt64(expected, 16);
        Assert.True(available - heap >= Fixture.Gib + Fixture.Gib / 2);
    }

    [Fact]
    public void SerialFallbackCannotBypassParallelOrLastMomentAdmission()
    {
        var minimum = 3 * Fixture.Gib;
        Assert.False(ExecutionScheduling.CanLaunchAdditional(0, 1, minimum - 1, serialMemoryProfile: true));
        Assert.False(ExecutionScheduling.CanLaunchAdditional(0, 4, minimum, serialMemoryProfile: true));
        Assert.False(ExecutionScheduling.CanLaunchAdditional(1, 4, minimum, serialMemoryProfile: true));
        var environment = new Dictionary<string, string?> { ["KEEP"] = "exact" };
        Assert.Throws<InvalidDataException>(() => ExecutionScheduling.ConfigureWorkerEnvironment(environment, "heavy", minimum - 1, serialMemoryProfile: true));
        Assert.Single(environment); Assert.Equal("exact", environment["KEEP"]);
    }

    [Theory]
    [InlineData(1)]
    [InlineData(2)]
    [InlineData(4)]
    public void FullQualificationRechecksEveryNativeBatchAndPreservesDurations(int partitions)
    {
        using var fixture = new Fixture(partitions: partitions);
        fixture.WriteAll("all");
        Assert.Equal(fixture.Plan.Cases.Length, TrxVerifier.VerifyAll(fixture.Plan, fixture.Hash, fixture.Root).Sum(row => row.Cases));
        var timings = TestTimings.FromQualifiedResults(fixture.Plan, fixture.Hash, fixture.Root);
        Assert.Equal(fixture.Plan.Cases.Length, timings.Methods.Sum(row => row.Cases));
        Assert.All(timings.Methods, row => Assert.Equal(TimeSpan.TicksPerSecond / 2, row.AverageTicks));
        var batch = ExecutionScheduling.Batches(fixture.Plan, 0, batchCount: partitions)[0];
        var path = Path.Combine(fixture.Root, "shard-0", "batches", batch.Id, "run.json");
        var invocation = JsonSerializer.Deserialize<BatchRun>(File.ReadAllText(path))!;
        File.WriteAllText(path, JsonSerializer.Serialize(invocation with { ExitCode = 17 }));
        Assert.Throws<InvalidDataException>(() => TrxVerifier.VerifyAll(fixture.Plan, fixture.Hash, fixture.Root));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(3)]
    [InlineData(8)]
    public void UnsupportedPartitionCountsCannotAlterTheCatalog(int count)
    {
        using var fixture = new Fixture();
        Assert.Throws<InvalidDataException>(() => ExecutionScheduling.Batches(fixture.Plan, 0, batchCount: count));
        fixture.WriteAll("all");
        var path = Path.Combine(fixture.Root, "shard-0", "run.json");
        var run = JsonSerializer.Deserialize<ShardRun>(File.ReadAllText(path))!;
        File.WriteAllText(path, JsonSerializer.Serialize(run with { BatchCount = count }));
        Assert.Throws<InvalidDataException>(() => TrxVerifier.VerifyAll(fixture.Plan, fixture.Hash, fixture.Root));
    }

    [Theory]
    [InlineData(null)]
    [InlineData(1)]
    [InlineData(2)]
    public void MissingOrAlteredPartitionReceiptCannotQualifyFourPartitionResults(int? count)
    {
        using var fixture = new Fixture();
        fixture.WriteAll("all");
        var path = Path.Combine(fixture.Root, "shard-0", "run.json");
        var run = JsonSerializer.Deserialize<ShardRun>(File.ReadAllText(path))!;
        File.WriteAllText(path, JsonSerializer.Serialize(run with { BatchCount = count }));
        Assert.Throws<InvalidDataException>(() => TrxVerifier.VerifyAll(fixture.Plan, fixture.Hash, fixture.Root));
    }

    [Theory]
    [InlineData("native")]
    [InlineData("skipped")]
    [InlineData("missing")]
    [InlineData("duplicate")]
    [InlineData("extra-directory")]
    [InlineData("wrong-method")]
    [InlineData("wrong-batch")]
    public void MergeRejectsIncompleteAlteredOrUnsuccessfulBatches(string scenario)
    {
        using var fixture = new Fixture();
        var directory = fixture.WriteBatches(0, "all");
        var batch = ExecutionScheduling.Batches(fixture.Plan, 0)[0];
        var root = Path.Combine(directory, "batches", batch.Id);
        if (scenario is "native" or "wrong-batch")
        {
            var path = Path.Combine(root, "run.json");
            var invocation = JsonSerializer.Deserialize<BatchRun>(File.ReadAllText(path))!;
            File.WriteAllText(path, JsonSerializer.Serialize(scenario == "native" ? invocation with { ExitCode = 1 } : invocation with { Batch = "heavy-9" }));
        }
        else if (scenario == "extra-directory") Directory.CreateDirectory(Path.Combine(directory, "batches", "unplanned-0"));
        else
        {
            var path = Path.Combine(root, "results.trx");
            var document = XDocument.Load(path);
            var row = document.Descendants(Fixture.Ns + "UnitTestResult").First();
            if (scenario == "skipped") row.SetAttributeValue("outcome", "NotExecuted");
            if (scenario == "missing") row.Remove();
            if (scenario == "duplicate") row.AddAfterSelf(new XElement(row));
            if (scenario == "wrong-method") document.Descendants(Fixture.Ns + "TestMethod").First().SetAttributeValue("name", "Unplanned");
            document.Save(path);
        }
        Assert.Throws<InvalidDataException>(() => BatchResults.Merge(fixture.Plan, fixture.Hash, 0, directory, "all", Path.Combine(directory, "results.trx"), 4));
        Assert.False(File.Exists(Path.Combine(directory, "results.trx")));
    }

    [Theory]
    [InlineData("fast")]
    [InlineData("heavy")]
    public void PartialSuitesHaveExactCoverageButCannotBecomeFullQualification(string suite)
    {
        using var fixture = new Fixture();
        fixture.WriteAll(suite);
        var selected = Enumerable.Range(0, 4).Select(shard => BatchResults.VerifySubset(fixture.Plan, fixture.Hash, shard,
            Path.Combine(fixture.Root, $"shard-{shard}"), suite)).ToArray();
        Assert.All(selected, row => { Assert.False(row.Qualified); Assert.True(row.SubsetPassed); });
        Assert.Equal(Enumerable.Range(0, 4).SelectMany(shard => ExecutionScheduling.Batches(fixture.Plan, shard, suite)).Sum(batch => batch.Cases.Length), selected.Sum(row => row.Cases));
        Assert.Throws<InvalidDataException>(() => TrxVerifier.VerifyAll(fixture.Plan, fixture.Hash, fixture.Root));
        Assert.Throws<InvalidDataException>(() => TestTimings.FromQualifiedResults(fixture.Plan, fixture.Hash, fixture.Root));
    }

    [Fact]
    public void AnEmptyPartialShardHasExplicitZeroCoverageAndCannotPassAsAFullRun()
    {
        using var fixture = new Fixture(allExclusive: true);
        fixture.WriteAll("fast");
        Assert.Empty(ExecutionScheduling.Batches(fixture.Plan, 0, "fast"));
        var result = BatchResults.VerifySubset(fixture.Plan, fixture.Hash, 0, Path.Combine(fixture.Root, "shard-0"), "fast");
        Assert.Equal(0, result.Cases);
        Assert.False(result.Qualified);
        Assert.Throws<InvalidDataException>(() => TrxVerifier.VerifyAll(fixture.Plan, fixture.Hash, fixture.Root));
    }

    [Theory]
    [InlineData("{}")]
    [InlineData("{\"parallelizeTestCollections\":true,\"maxParallelThreads\":1}")]
    [InlineData("{\"parallelizeTestCollections\":false,\"maxParallelThreads\":2}")]
    public void ASecondLayerOfXunitConcurrencyIsRejected(string json)
    {
        using var fixture = new Fixture();
        File.WriteAllText(Path.Combine(fixture.Root, "xunit.runner.json"), json);
        Assert.Throws<InvalidDataException>(() => ExecutionScheduling.RequireSerialXunit(fixture.Root));
        File.WriteAllText(Path.Combine(fixture.Root, "xunit.runner.json"), "{\"parallelizeTestCollections\":false,\"maxParallelThreads\":1}");
        ExecutionScheduling.RequireSerialXunit(fixture.Root);
    }

    private sealed class Fixture : IDisposable
    {
        public const ulong Gib = 1024UL * 1024 * 1024;
        public static readonly XNamespace Ns = "http://microsoft.com/schemas/VisualStudio/TeamTest/2010";
        public string Root { get; } = Path.Combine(Path.GetTempPath(), "pp-bounded-tests-" + Guid.NewGuid().ToString("N"));
        public TestPlan Plan { get; }
        public string Hash { get; } = new('a', 64);
        private int Partitions { get; }

        public Fixture(bool allExclusive = false, int partitions = 4)
        {
            Partitions = partitions;
            Directory.CreateDirectory(Root);
            var methods = Enumerable.Range(0, 32).Select(index => "Tests.Case.Method" + index).ToArray();
            var cases = methods.SelectMany(method => Enumerable.Range(0, 2).Select(index => new DiscoveredCase(Guid.NewGuid(), method, method + " row " + index)));
            var timings = methods.Select((method, index) => new MethodTiming(method, index % 2 == 0 || index == 31
                ? TimeSpan.TicksPerSecond / 2 : TimeSpan.TicksPerSecond * 2, 2)).ToArray();
            var profile = new ExecutionProfile(1, TimeSpan.TicksPerSecond, 4, [], [methods[0]],
                allExclusive ? [] : methods.Where(method => method != "Tests.Case.Method31").Order(StringComparer.Ordinal).ToArray());
            Plan = ShardPlan.Create(new string('b', 40), "tests.dll", [new ArtifactPin("tests.dll", new string('c', 64))], cases, 4, timings, profile);
        }

        public string WriteBatches(int shard, string suite)
        {
            var directory = Path.Combine(Root, $"shard-{shard}");
            Directory.CreateDirectory(Path.Combine(directory, "batches"));
            foreach (var batch in ExecutionScheduling.Batches(Plan, shard, suite, Partitions))
            {
                var root = Path.Combine(directory, "batches", batch.Id);
                Directory.CreateDirectory(root);
                var now = DateTime.UtcNow;
                File.WriteAllText(Path.Combine(root, "run.json"), JsonSerializer.Serialize(new BatchRun(1, Plan.Revision, Hash, shard,
                    batch.Id, batch.Lane, Plan.Artifacts[0].Sha256, now, now, 0, null)));
                var rows = batch.Cases;
                var counters = new XElement(Ns + "Counters", new XAttribute("total", rows.Length), new XAttribute("executed", rows.Length), new XAttribute("passed", rows.Length));
                foreach (var name in new[] { "failed", "error", "timeout", "aborted", "inconclusive", "passedButRunAborted", "notRunnable", "notExecuted", "disconnected", "warning", "inProgress", "pending" }) counters.Add(new XAttribute(name, 0));
                new XDocument(new XElement(Ns + "TestRun",
                    new XElement(Ns + "Results", rows.Select(row => new XElement(Ns + "UnitTestResult", new XAttribute("testId", row.Id),
                        new XAttribute("executionId", Guid.NewGuid()), new XAttribute("testName", row.DisplayName), new XAttribute("duration", "00:00:00.5000000"), new XAttribute("outcome", "Passed")))),
                    new XElement(Ns + "TestDefinitions", rows.Select(row => new XElement(Ns + "UnitTest", new XAttribute("id", row.Id), new XAttribute("name", row.DisplayName),
                        new XElement(Ns + "TestMethod", new XAttribute("className", row.FullyQualifiedName[..row.FullyQualifiedName.LastIndexOf('.')]), new XAttribute("name", row.FullyQualifiedName[(row.FullyQualifiedName.LastIndexOf('.') + 1)..]))))),
                    new XElement(Ns + "ResultSummary", new XAttribute("outcome", "Completed"), counters))).Save(Path.Combine(root, "results.trx"));
            }
            return directory;
        }

        public void WriteAll(string suite)
        {
            for (var shard = 0; shard < 4; shard++)
            {
                var directory = WriteBatches(shard, suite);
                BatchResults.Merge(Plan, Hash, shard, directory, suite, Path.Combine(directory, suite == "all" ? "results.trx" : "subset-results.trx"), Partitions);
                var now = DateTime.UtcNow;
                File.WriteAllText(Path.Combine(directory, "run.json"), JsonSerializer.Serialize(new ShardRun(1, Plan.Revision, Hash,
                    shard, Plan.Artifacts[0].Sha256, now, now, 0, null, suite, Partitions)));
            }
        }

        public void Dispose() => Directory.Delete(Root, recursive: true);
    }
}
