using System.Text.RegularExpressions;
using System.Text.Json;

namespace PayPlanner.TestShards;

public sealed record ExecutionProfile(int SchemaVersion, long FastThresholdTicks, int BatchCount,
    string[] ExclusiveClasses, string[] ExclusiveMethods, string[] ReviewedMethods)
{
    public const int LaneBalancedVersion = 2;
    public const int FixtureBalancedVersion = 3;
    public const int FinancialRowsVersion = 4;
    public const int GeneratedRowsVersion = 5;
    public const int SpreadFixturesVersion = 6;
    public const int FixtureHeadroomVersion = 7;

    public static ExecutionProfile Bounded() => new(FixtureHeadroomVersion, TimeSpan.TicksPerSecond, 4,
        Names("DatabaseBackupPostgreSqlCancellationTests", "DatabaseBackupSnapshotSessionTests",
            "DatabaseRestoreDrillEndToEndPostgreSqlTests", "DatabaseRestoreManagedReplicasTests",
            // Keep the SQLite writer deadline and its nine concurrent callers isolated from other test hosts.
            "TaskFileQueueWireIntegrationTests", "UserActivitySqliteWriteBudgetTests", "VerifiedStorageReadLoadTests"),
        Names(
            "CaseDocumentRetirementBrowserTests.RealBrowserRetiresOwnedAttemptAndSeparatelyUploadsDocumentAndVersion",
            "DatabaseBackupServiceS3Tests.RestoredFullModelQualifiesProtectedSettingsWithCopiedKeysWithoutSourceRing",
            // Keep the recovery worker's 15-second publication deadline independent of a second test host.
            "InternalChatControllerTests.ChatSendRecoveryHostedWorkerUsesFreshScopeAfterCopyProcessing",
            "InternalChatManagedWireTests.RealBrowserChatYandexCopiesKeepChangedDraftAcrossReloadAndExplicitResume",
            "ManagedCaseDocumentWireTests.RealBrowserCourtYandexCopiesKeepControlsAndShowPendingThenReadySummary",
            "ManagedCaseDocumentWireTests.RealBrowserFinancialLostReadyAcknowledgementDiscoversOriginalWinnerWithoutNewPost",
            "ManagedCaseDocumentWireTests.RealBrowserFinancialYandexCopiesPreserveAttemptAndUnsavedCaseFields",
            "ManagedCaseDocumentWireTests.RealBrowserGeneratedLostAckReplaysOriginalAttemptWithoutDuplicate",
            // Keep the 15-second write barrier independent of concurrent test hosts.
            "ManagedCaseDocumentWireTests.RealHttpGeneratedReservationLostLocalAckRecoversFrozenBytesWithYandexGateAcrossRestart",
            // Both SignalR clients must join before enabling the worker under the original 20-second deadline.
            "ManagedTaskFileUploadServiceTests.HostedWorkerRespectsLiveRecipientAndPreferencesWithoutStatusPolling",
            "MigrationsAssemblyStartupTests.ApiStartsAndMigratesWithItsOwnDependencyManifest",
            "StorageStageCapacityServiceTests.IndependentCheckpointWriterRetainsExactBoundaryAcrossKill",
            "StorageStageCapacityServiceTests.IndependentEvidenceZipMeasuresSuccessfulProducerResources",
            "StorageStageCapacityServiceTests.IndependentEvidenceZipPartialFaultRetainsBytesAndDebtAcrossKill",
            "StorageStageCapacityServiceTests.IndependentOriginalReadMeasuresSuccessfulProducerResources",
            "StorageStageCapacityServiceTests.IndependentOriginalReadPartialFaultRetainsBytesAndDebtAcrossKill",
            "StorageStageCapacityServiceTests.IndependentOriginalReadProducerRetainsExactBoundaryAcrossKill",
            "StorageStageCapacityServiceTests.IndependentPartialCheckpointFaultRetainsBytesAndDebtAcrossKill",
            "StorageStageCapacityServiceTests.IndependentSignaturePdfMeasuresSuccessfulProducerResources",
            "StorageStageCapacityServiceTests.IndependentSignaturePdfPartialFaultRetainsBytesAndDebtAcrossKill",
            "StorageStageCapacityServiceTests.IndependentWriterFenceSurvivesAgeAndAllowsOnlyProvenRecovery",
            "StorageStageFileIdentityTests.ActualIdentityIsStableAcrossIndependentProcessAndDoesNotChangeBytesOrPosition",
            "StorageStageRecoveryWireTests.BrowserConfirmsOnlyCompleteStageAgainstOwnedBackend",
            "StorageStageReleasedMarkerWireTests.BrowserRemovesOnlyProvenReleasedMarkerAndKeepsForeignBytes",
            "StorageStageWriterRecoveryWireTests.BrowserRecoveryRechecksChangedFileAndRetainsLiveWriter",
            "SyntheticWritableBackendProcessTests.BrowserWorkingUploadRecoversLostResponseWithoutDuplicateInEitherCard"),
        TestTimings.ReadBaseline().Methods.Select(row => row.FullyQualifiedName).Order(StringComparer.Ordinal).ToArray());

    private static string[] Names(params string[] names) => names.Select(name => "PayPlanner.Api.Tests." + name)
        .Order(StringComparer.Ordinal).ToArray();
}

public sealed record ExecutionBatch(string Id, string Lane, PlannedCase[] Cases, decimal EstimatedTicks);
public sealed record BatchRun(int SchemaVersion, string Revision, string ManifestSha256, int Shard, string Batch,
    string Lane, string AssemblySha256, DateTime StartedUtc, DateTime FinishedUtc, int ExitCode, string? ErrorKind);
public sealed record SubsetQualification(bool Qualified, bool SubsetPassed, string Suite, int Shard, int Cases,
    string ManifestSha256, string Revision);

/// <summary>Scheduling changes execution order only; every discovered case remains in its outer shard.</summary>
public static class ExecutionScheduling
{
    // This theory uses independent databases per row. Its four 50-case groups
    // were checked against the exact catalog and exercised with two workers.
    public const string SplitBankScopeTheory = "PayPlanner.Api.Tests.MoneyOperationsControllerTests.BankPackageScope_RejectsWholeForbiddenPackageBeforeReadOrMutation";

    // Each row owns a loopback endpoint, process root and SQLite or PostgreSQL clone.
    public const string SplitFinancialTheory = "PayPlanner.Api.Tests.ManagedCaseDocumentWireTests.RealHttpFinancialYandexCopiesPublishOneFrozenFinancialResultAcrossRestart";
    public const string SplitGeneratedTheory = "PayPlanner.Api.Tests.ManagedCaseDocumentWireTests.RealHttpGeneratedYandexCopiesPublishFrozenDocumentOnceAcrossRestart";

    internal static bool UsesRowFilters(string method, ExecutionProfile profile) =>
        method == SplitBankScopeTheory ||
        (method == SplitFinancialTheory && profile.SchemaVersion >= ExecutionProfile.FinancialRowsVersion) ||
        (method == SplitGeneratedTheory && profile.SchemaVersion >= ExecutionProfile.GeneratedRowsVersion);

    private const ulong Gib = 1024UL * 1024 * 1024;
    internal const long FixtureBudgetTicks = 120 * TimeSpan.TicksPerSecond;
    private const ulong OrdinaryHeapBytes = 2 * Gib;
    private const ulong ExclusiveHeapBytes = 3 * Gib;
    private const ulong ReservedBytes = 4 * Gib;
    private const ulong SerialReserveBytes = Gib + Gib / 2;
    private const ulong MinimumSerialHeapBytes = Gib + Gib / 2;

    public static void RequireSerialXunit(string runtime)
    {
        using var document = JsonDocument.Parse(File.ReadAllText(Path.Combine(runtime, "xunit.runner.json")));
        var root = document.RootElement;
        ShardPlan.Require(root.TryGetProperty("parallelizeTestCollections", out var parallel) && parallel.ValueKind == JsonValueKind.False
            && root.TryGetProperty("maxParallelThreads", out var threads) && threads.TryGetInt32(out var count) && count == 1,
            "Bounded process execution requires serial xUnit collections and one thread inside every worker.");
    }

    public static void Validate(ExecutionProfile profile)
    {
        ShardPlan.Require(profile.SchemaVersion is 1 or ExecutionProfile.LaneBalancedVersion
                or ExecutionProfile.FixtureBalancedVersion or ExecutionProfile.FinancialRowsVersion or ExecutionProfile.GeneratedRowsVersion
                or ExecutionProfile.SpreadFixturesVersion or ExecutionProfile.FixtureHeadroomVersion
            && profile.FastThresholdTicks == TimeSpan.TicksPerSecond
            && profile.BatchCount == 4, "Unsupported bounded execution profile.");
        foreach (var names in new[] { profile.ExclusiveClasses, profile.ExclusiveMethods, profile.ReviewedMethods })
            ShardPlan.Require(names is not null && names.SequenceEqual(names.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal))
                && names.All(name => Regex.IsMatch(name, @"\A[A-Za-z_][A-Za-z0-9_+`]*(?:\.[A-Za-z_][A-Za-z0-9_+`]*)+\z", RegexOptions.CultureInvariant)),
                "Execution exclusions must be canonical exact names.");
    }

    public static string Lane(TestPlan plan, string method)
    {
        var profile = plan.Execution ?? throw new InvalidDataException("A bounded execution profile is required.");
        return CreateLaneSelector(profile, TimingEstimates(plan))(method);
    }

    internal static Func<string, bool> CreateExclusiveClassifier(ExecutionProfile profile)
    {
        var classes = profile.ExclusiveClasses.ToHashSet(StringComparer.Ordinal);
        var methods = profile.ExclusiveMethods.ToHashSet(StringComparer.Ordinal);
        var reviewed = profile.ReviewedMethods.ToHashSet(StringComparer.Ordinal);
        return method => !reviewed.Contains(method) || classes.Contains(method[..method.LastIndexOf('.')]) || methods.Contains(method);
    }

    internal static Func<string, string> CreateLaneSelector(ExecutionProfile profile, IReadOnlyDictionary<string, long> estimates)
    {
        var isExclusive = CreateExclusiveClassifier(profile);
        return method => isExclusive(method) ? "exclusive"
            : estimates.TryGetValue(method, out var duration) && duration < profile.FastThresholdTicks ? "fast" : "heavy";
    }

    private static Dictionary<string, long> TimingEstimates(TestPlan plan) =>
        plan.Timings?.ToDictionary(row => row.FullyQualifiedName, row => row.AverageTicks, StringComparer.Ordinal)
        ?? new(StringComparer.Ordinal);

    // xUnit creates a fresh class fixture in each testhost. Pack small methods of
    // the same class together at BOTH scheduling levels. Keep the input in the
    // original longest-first order, including the tie break for reviewed row groups.
    internal static T[][] PackFixtures<T>(T[] ordered, ExecutionProfile? profile, int minimumGroups,
        Func<T, string> method, Func<T, int> rows, Func<T, decimal> cost,
        IReadOnlyDictionary<string, long> estimates)
    {
        T[][] Separate() => ordered.Select(item => new[] { item }).ToArray();
        if (profile is not { SchemaVersion: >= ExecutionProfile.FixtureBalancedVersion }) return Separate();

        var laneOf = CreateLaneSelector(profile, estimates);
        var packs = new List<List<T>>();
        var open = new Dictionary<(string Class, string Lane), (List<T> Items, int Cases, decimal Cost)>();
        foreach (var item in ordered)
        {
            var name = method(item);
            // Unmeasured methods have no reliable upper estimate. Preserve the
            // individually addressable groups of reviewed theories.
            if (UsesRowFilters(name, profile) || !estimates.ContainsKey(name))
            {
                packs.Add([item]);
                continue;
            }
            var lane = laneOf(name);
            var key = (name[..name.LastIndexOf('.')], lane);
            var count = rows(item);
            var ticks = cost(item);
            var limit = lane == "fast" ? 15 * TimeSpan.TicksPerSecond : FixtureBudgetTicks;
            if (!open.TryGetValue(key, out var pack) || pack.Items.Count >= 48 ||
                pack.Cases + count > 192 || pack.Cost + ticks > limit)
            {
                pack = ([], 0, 0);
                packs.Add(pack.Items);
            }
            pack.Items.Add(item);
            open[key] = (pack.Items, pack.Cases + count, pack.Cost + ticks);
        }
        // Small catalogues must still fill every requested shard / batch.
        return packs.Count < minimumGroups ? Separate() : packs.Select(pack => pack.ToArray()).ToArray();
    }

    public static ExecutionBatch[] Batches(TestPlan plan, int shard, string suite = "all", int? batchCount = null)
    {
        ShardPlan.Require(shard >= 0 && shard < plan.ShardCount, "Invalid shard index.");
        ShardPlan.Require(suite is "all" or "fast" or "heavy", "Unsupported execution suite.");
        var profile = plan.Execution ?? throw new InvalidDataException("A bounded execution profile is required.");
        Validate(profile);
        var partitions = batchCount ?? profile.BatchCount;
        ShardPlan.Require(partitions is 1 or 2 or 4 && partitions <= profile.BatchCount, "Unsupported execution partition count.");
        var estimates = TimingEstimates(plan);
        var fallback = estimates.Count == 0 ? TimeSpan.TicksPerSecond : estimates.Values.Order().ElementAt(estimates.Count / 2);
        var groupLane = CreateLaneSelector(profile, estimates);
        var groups = plan.Cases.Where(row => row.Shard == shard).GroupBy(row => row.FullyQualifiedName, StringComparer.Ordinal)
            .SelectMany(group => UsesRowFilters(group.Key, profile) && groupLane(group.Key) != "exclusive"
                ? group.GroupBy(row => row.DisplayName, StringComparer.OrdinalIgnoreCase)
                    .Select(part => (Method: group.Key, Identity: part.Key, Cases: part.ToArray()))
                : new[] { (Method: group.Key, Identity: "", Cases: group.ToArray()) }).ToArray();
        var result = new List<ExecutionBatch>();
        foreach (var lane in new[] { "fast", "heavy", "exclusive" })
        {
            if (suite == "fast" && lane != "fast" || suite == "heavy" && lane == "fast") continue;
            decimal Weight((string Method, string Identity, PlannedCase[] Cases) group) => (decimal)estimates.GetValueOrDefault(group.Method, fallback) * group.Cases.Length;
            var selected = groups.Where(group => groupLane(group.Method) == lane).OrderByDescending(Weight)
                .ThenBy(group => group.Method, StringComparer.Ordinal)
                // Keep equal-cost PostgreSQL variants together in the queue so workers alternate them.
                .ThenByDescending(group => group.Method == SplitGeneratedTheory
                    && group.Identity.EndsWith(", postgres: True)", StringComparison.Ordinal))
                .ThenBy(group => group.Identity, StringComparer.Ordinal).ToArray();
            // Partition exclusive work even on a one-worker host. Each part
            // keeps its own native result; the scheduler still admits only one
            // exclusive worker and never splits an unreviewed method's rows.
            var count = Math.Min(selected.Length, lane == "exclusive" ? profile.BatchCount : partitions);
            var loads = new decimal[count];
            var rows = Enumerable.Range(0, count).Select(_ => new List<PlannedCase>()).ToArray();
            var packs = PackFixtures(selected, profile, count, group => group.Method, group => group.Cases.Length, Weight, estimates);
            foreach (var pack in packs.OrderByDescending(items => items.Sum(Weight)))
            {
                var index = Enumerable.Range(0, count).OrderBy(index => loads[index]).ThenBy(index => index).First();
                foreach (var group in pack)
                {
                    rows[index].AddRange(group.Cases);
                    loads[index] += Weight(group);
                }
            }
            for (var index = 0; index < count; index++) result.Add(new($"{lane}-{index}", lane,
                rows[index].OrderBy(row => row.FullyQualifiedName, StringComparer.Ordinal).ThenBy(row => row.Id).ToArray(), loads[index]));
        }
        return result.ToArray();
    }

    public static int WorkerBudget(string requested, ulong availableBytes, int processors)
    {
        ShardPlan.Require(requested is "auto" or "1" or "2" or "4", "Workers must be auto, 1, 2 or 4.");
        ShardPlan.Require(processors > 0, "The host processor count is unavailable.");
        ShardPlan.Require(availableBytes >= Gib, "Available RAM fell below the 1 GiB execution floor; retained results are incomplete.");
        var safe = availableBytes >= ReservedBytes + 4 * OrdinaryHeapBytes && processors >= 8 ? 4
            : availableBytes >= ReservedBytes + 2 * OrdinaryHeapBytes && processors >= 4 ? 2 : 1;
        return requested == "auto" ? safe : Math.Min(safe, int.Parse(requested, System.Globalization.CultureInfo.InvariantCulture));
    }

    // Partitioning does not launch processes. Keep enough independent batches for a
    // later memory increase while retaining the requested and processor limits.
    public static int PartitionCapacity(string requested, int processors)
    {
        ShardPlan.Require(requested is "auto" or "1" or "2" or "4", "Workers must be auto, 1, 2 or 4.");
        ShardPlan.Require(processors > 0, "The host processor count is unavailable.");
        var processorLimit = processors >= 8 ? 4 : processors >= 4 ? 2 : 1;
        return requested == "auto" ? processorLimit : Math.Min(processorLimit, int.Parse(requested, System.Globalization.CultureInfo.InvariantCulture));
    }

    public static bool CanLaunchAdditional(int active, int initialBudget, ulong availableBytes, string lane = "heavy", bool serialMemoryProfile = false)
    {
        ShardPlan.Require(active >= 0 && initialBudget is 1 or 2 or 4, "Invalid execution worker state.");
        ShardPlan.Require(lane is "fast" or "heavy" or "exclusive", "Unsupported execution lane.");
        // Parallel admission retains its full reserve. The explicitly selected
        // serial profile needs a bounded heap plus 1.5 GiB for the host and owned
        // children. A later parallel sibling still needs the ordinary reserve.
        return active < initialBudget && (lane != "exclusive" || active == 0)
            && (availableBytes >= ReservedBytes + OrdinaryHeapBytes
                || serialMemoryProfile && active == 0 && initialBudget == 1 && availableBytes >= SerialReserveBytes + MinimumSerialHeapBytes);
    }

    public static void ConfigureWorkerEnvironment(IDictionary<string, string?> environment, string lane, ulong? availableBytes = null, bool serialMemoryProfile = false)
    {
        ShardPlan.Require(lane is "fast" or "heavy" or "exclusive", "Unsupported execution lane.");
        var heap = lane == "exclusive" ? ExclusiveHeapBytes : OrdinaryHeapBytes;
        if (availableBytes is { } available)
        {
            if (serialMemoryProfile)
            {
                ShardPlan.Require(available >= SerialReserveBytes + MinimumSerialHeapBytes,
                    "The serial test-host memory reserve is unavailable immediately before launch.");
                heap = available >= SerialReserveBytes + heap ? heap
                    : available >= SerialReserveBytes + OrdinaryHeapBytes ? OrdinaryHeapBytes : MinimumSerialHeapBytes;
            }
            else
            {
                ShardPlan.Require(available >= ReservedBytes + OrdinaryHeapBytes,
                    "The test-host memory reserve is unavailable immediately before launch.");
                if (lane == "exclusive" && available < ReservedBytes + ExclusiveHeapBytes) heap = OrdinaryHeapBytes;
            }
        }
        environment["Email__Enabled"] = "false";
        environment["BackgroundServices__Enabled"] = "false";
        environment["DOTNET_PROCESSOR_COUNT"] = "2";
        foreach (var key in environment.Keys.Where(key => key.StartsWith("DOTNET_GCHeapHardLimit", StringComparison.OrdinalIgnoreCase)
                     || key.StartsWith("COMPlus_GCHeapHardLimit", StringComparison.OrdinalIgnoreCase)).ToArray()) environment.Remove(key);
        environment["DOTNET_GCHeapHardLimit"] = heap.ToString("X", System.Globalization.CultureInfo.InvariantCulture);
    }
}
