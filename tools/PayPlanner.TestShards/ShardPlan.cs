using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using System.Xml;

namespace PayPlanner.TestShards;

public sealed record DiscoveredCase(Guid Id, string FullyQualifiedName, string DisplayName);
public sealed record PlannedCase(Guid Id, string FullyQualifiedName, string DisplayName, int Shard);
public sealed record ArtifactPin(string Path, string Sha256);
public sealed record TestPlan(int SchemaVersion, string Revision, int ShardCount, string AssemblyPath,
    ArtifactPin[] Artifacts, PlannedCase[] Cases, MethodTiming[]? Timings = null, ExecutionProfile? Execution = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool WeightExclusiveLoad = false);
public sealed record ShardRun(int SchemaVersion, string Revision, string ManifestSha256, int Shard,
    string AssemblySha256, DateTime StartedUtc, DateTime FinishedUtc, int ExitCode, string? ErrorKind, string Suite = "all", int? BatchCount = null);

public static partial class ShardPlan
{
    public const int SchemaVersion = 1;
    public static readonly JsonSerializerOptions Json = new() { WriteIndented = true, PropertyNameCaseInsensitive = false };

    public static TestPlan Create(string revision, string assemblyPath, ArtifactPin[] artifacts,
        IEnumerable<DiscoveredCase> discovered, int shardCount, MethodTiming[]? timings = null, ExecutionProfile? execution = null,
        bool weightExclusiveLoad = false)
    {
        Require(Hex40().IsMatch(revision), "Revision must be an exact Git SHA.");
        Require(!weightExclusiveLoad || execution is not null, "Exclusive-load weighting requires bounded execution.");
        if (execution is not null) ExecutionScheduling.Validate(execution);
        Require(shardCount is 4 or 8 or 12 or 16, "The release gate supports 4, 8, 12, or 16 shards.");
        ValidateRelativePath(assemblyPath);
        Require(artifacts.Length > 0, "Artifact pins are missing.");
        Require(artifacts.Select(pin => pin.Path).Distinct(StringComparer.OrdinalIgnoreCase).Count() == artifacts.Length, "Duplicate artifact path.");
        foreach (var pin in artifacts)
        {
            ValidateRelativePath(pin.Path);
            Require(Hex64().IsMatch(pin.Sha256), "Invalid artifact hash.");
        }
        Require(artifacts.Count(pin => pin.Path == assemblyPath) == 1, "The test assembly must be pinned.");
        var cases = discovered.ToArray();
        Require(cases.Length > 0, "Discovery returned no tests.");
        Require(cases.Select(row => row.Id).Distinct().Count() == cases.Length, "Duplicate discovered test ID.");
        foreach (var row in cases)
        {
            Require(row.Id != Guid.Empty, "Empty test identity.");
            Require(MethodName().IsMatch(row.FullyQualifiedName), "Unsupported test method name in filter.");
            Require(!string.IsNullOrWhiteSpace(row.DisplayName), "Missing display name.");
        }
        if (timings is not null)
        {
            Require(timings.All(row => MethodName().IsMatch(row.FullyQualifiedName) && row.AverageTicks > 0 && row.Cases > 0), "Invalid timing estimate.");
            Require(timings.Select(row => row.FullyQualifiedName).Distinct(StringComparer.Ordinal).Count() == timings.Length, "Duplicate timing method.");
            var methods = cases.Select(row => row.FullyQualifiedName).ToHashSet(StringComparer.Ordinal);
            timings = timings.Where(row => methods.Contains(row.FullyQualifiedName)).OrderBy(row => row.FullyQualifiedName, StringComparer.Ordinal).ToArray();
        }
        var estimates = timings?.ToDictionary(row => row.FullyQualifiedName, row => row.AverageTicks, StringComparer.Ordinal)
            ?? new(StringComparer.Ordinal);
        var fallback = timings is { Length: > 0 } ? timings.Select(row => row.AverageTicks).Order().ElementAt(timings.Length / 2) : 1L;
        var isExclusive = weightExclusiveLoad ? ExecutionScheduling.CreateExclusiveClassifier(execution!) : null;
        // Hosted workers run two ordinary batches but only one exclusive batch at a time.
        decimal Duration(IGrouping<string, DiscoveredCase> group) =>
            (decimal)estimates.GetValueOrDefault(group.Key, fallback) * group.Count();
        decimal Weight(IGrouping<string, DiscoveredCase> group) =>
            Duration(group) * (isExclusive?.Invoke(group.Key) == true ? 2 : 1);
        var groups = cases.GroupBy(row => row.FullyQualifiedName, StringComparer.Ordinal)
            .OrderByDescending(Weight).ThenBy(group => group.Key, StringComparer.Ordinal).ToArray();
        Require(groups.Length >= shardCount, "Too few methods for the requested nonempty shards.");
        var selectLane = execution is { SchemaVersion: ExecutionProfile.LaneBalancedVersion }
            ? ExecutionScheduling.CreateLaneSelector(execution, estimates) : null;
        var laneLoads = new Dictionary<string, decimal[]>(StringComparer.Ordinal)
        {
            ["fast"] = new decimal[shardCount],
            ["heavy"] = new decimal[shardCount],
            ["exclusive"] = new decimal[shardCount],
        };
        var loads = new decimal[shardCount];
        var hostedLane = execution is { SchemaVersion: >= ExecutionProfile.FixtureBalancedVersion } && weightExclusiveLoad
            ? ExecutionScheduling.CreateLaneSelector(execution, estimates) : null;
        var longestFast = new decimal[shardCount];
        var longestHeavy = new decimal[shardCount];
        var planned = new List<PlannedCase>(cases.Length);
        var packs = ExecutionScheduling.PackFixtures(groups, execution, shardCount, group => group.Key,
            group => group.Count(), Duration, estimates);
        // Correlated fixture costs (notably database clones) can drift together.
        // Spread large serial fixtures first, then fill the remaining gaps by weight.
        // Only schedule complete packs, never change method filters or admission.
        var orderedPacks = packs.OrderByDescending(items => items.Sum(Weight));
        static string ClassOf(string name) => name[..name.LastIndexOf('.')];
        if (execution is { SchemaVersion: >= ExecutionProfile.SpreadFixturesVersion } && weightExclusiveLoad)
        {
            var fixtureWeights = packs.Where(items => isExclusive!(items[0].Key) && estimates.ContainsKey(items[0].Key))
                .GroupBy(items => ClassOf(items[0].Key), StringComparer.Ordinal)
                .Where(g => g.Count() >= shardCount)
                .ToDictionary(g => g.Key, g => g.Sum(items => items.Sum(Duration)), StringComparer.Ordinal);
            decimal Priority(IGrouping<string, DiscoveredCase>[] items)
            {
                // Never strand an indivisible, over-budget method at the tail.
                if (items.Sum(Duration) > ExecutionScheduling.FixtureBudgetTicks) return decimal.MaxValue;
                var name = items[0].Key;
                if (!isExclusive!(name) || !estimates.ContainsKey(name)) return 0;
                var estimate = fixtureWeights.GetValueOrDefault(ClassOf(name));
                return estimate >= TimeSpan.TicksPerMinute * shardCount ? estimate : 0;
            }
            orderedPacks = orderedPacks.OrderByDescending(Priority);
        }
        var serialByFixture = new Dictionary<string, decimal[]>(StringComparer.Ordinal);
        foreach (var pack in orderedPacks)
        {
            // Lanes run one after another. Balance each phase and use total load
            // to spread new lanes across runners, even with a small catalogue.
            var lane = selectLane is null ? loads : laneLoads[selectLane(pack[0].Key)];
            // Serial methods sharing a fixture tend to drift together on a slow
            // host. Allow 25% headroom on that fixture only for this placement.
            // The actual lane totals, timings and admission rules stay unchanged.
            decimal[]? related = null;
            if (execution is { SchemaVersion: ExecutionProfile.FixtureHeadroomVersion }
                && hostedLane?.Invoke(pack[0].Key) == "exclusive")
            {
                var fixture = ClassOf(pack[0].Key);
                if (!serialByFixture.TryGetValue(fixture, out related))
                    serialByFixture.Add(fixture, related = new decimal[shardCount]);
            }
            var shard = Enumerable.Range(0, shardCount)
                .OrderBy(index => lane[index] + (related?[index] ?? 0) / 4).ThenBy(index => loads[index]).First();
            foreach (var group in pack)
                foreach (var row in group) planned.Add(new(row.Id, row.FullyQualifiedName, row.DisplayName, shard));
            var duration = pack.Sum(Weight);
            if (related is not null) related[shard] += duration;
            if (hostedLane is null)
            {
                if (selectLane is not null) lane[shard] += duration;
                loads[shard] += duration;
                continue;
            }
            // Two ordinary workers cannot finish a lane earlier than its largest
            // indivisible pack. Express that lower bound in worker ticks. Exclusive
            // packs already carry twice their duration in Weight.
            var phase = hostedLane(pack[0].Key);
            laneLoads[phase][shard] += duration;
            if (pack[0].Key != ExecutionScheduling.SplitBankScopeTheory)
            {
                // VSTest cannot separate rows with case-insensitively equal names.
                var longest = duration;
                if (phase != "exclusive" && ExecutionScheduling.UsesRowFilters(pack[0].Key, execution!))
                {
                    var largestGroup = pack[0].GroupBy(row => row.DisplayName, StringComparer.OrdinalIgnoreCase).Max(g => g.Count());
                    longest = largestGroup * (decimal)estimates.GetValueOrDefault(pack[0].Key, fallback);
                }
                if (phase == "fast") longestFast[shard] = Math.Max(longestFast[shard], longest);
                if (phase == "heavy") longestHeavy[shard] = Math.Max(longestHeavy[shard], longest);
            }
            loads[shard] = laneLoads["exclusive"][shard]
                + Math.Max(laneLoads["fast"][shard], 2 * longestFast[shard])
                + Math.Max(laneLoads["heavy"][shard], 2 * longestHeavy[shard]);
        }
        return new(SchemaVersion, revision, shardCount, assemblyPath, artifacts.OrderBy(pin => pin.Path, StringComparer.Ordinal).ToArray(),
            planned.OrderBy(row => row.FullyQualifiedName, StringComparer.Ordinal).ThenBy(row => row.Id).ToArray(),
            timings, execution, weightExclusiveLoad);
    }

    public static void Validate(TestPlan plan)
    {
        Require(plan.SchemaVersion == SchemaVersion, "Unsupported plan schema.");
        var expected = Create(plan.Revision, plan.AssemblyPath, plan.Artifacts,
            plan.Cases.Select(row => new DiscoveredCase(row.Id, row.FullyQualifiedName, row.DisplayName)), plan.ShardCount,
            plan.Timings, plan.Execution, plan.WeightExclusiveLoad);
        Require(expected.Cases.SequenceEqual(plan.Cases), "Plan ordering or method assignment is invalid.");
        Require(expected.Timings is null ? plan.Timings is null : expected.Timings.SequenceEqual(plan.Timings!), "Plan timing estimates are not canonical.");
    }

    public static TestPlan Read(string path, string expectedHash)
    {
        Require(Hex64().IsMatch(expectedHash), "A producer manifest SHA256 is required.");
        var bytes = File.ReadAllBytes(path);
        Require(string.Equals(Convert.ToHexString(SHA256.HashData(bytes)), expectedHash, StringComparison.OrdinalIgnoreCase), "Manifest hash mismatch.");
        var plan = JsonSerializer.Deserialize<TestPlan>(bytes, Json) ?? throw new InvalidDataException("Empty manifest.");
        Validate(plan);
        return plan;
    }

    public static void VerifyArtifacts(TestPlan plan, string manifestPath)
    {
        foreach (var pin in plan.Artifacts)
            Require(string.Equals(HashFile(Resolve(manifestPath, pin.Path)), pin.Sha256, StringComparison.OrdinalIgnoreCase), "Compiled artifact hash mismatch.");
    }

    public static string Resolve(string manifestPath, string relativePath)
    {
        ValidateRelativePath(relativePath);
        var root = Path.GetFullPath(Path.GetDirectoryName(manifestPath)!);
        var resolved = Path.GetFullPath(Path.Combine(root, relativePath.Replace('/', Path.DirectorySeparatorChar)));
        Require(resolved.StartsWith(root + Path.DirectorySeparatorChar, OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal), "Artifact escapes manifest directory.");
        return resolved;
    }

    public static string Filter(TestPlan plan, int shard)
    {
        Require(shard >= 0 && shard < plan.ShardCount, "Invalid shard index.");
        var methods = plan.Cases.Where(row => row.Shard == shard).Select(row => row.FullyQualifiedName).Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToArray();
        Require(methods.Length > 0, "Shard has no tests.");
        return string.Join('|', methods.Select(method => $"FullyQualifiedName={method}"));
    }

    public static void WriteRunSettings(string path, TestPlan plan, int shard)
        => WriteRunSettings(path, Filter(plan, shard));

    public static void WriteRunSettings(string path, IEnumerable<PlannedCase> cases, ExecutionProfile profile)
    {
        var groups = cases.GroupBy(row => row.FullyQualifiedName, StringComparer.Ordinal).OrderBy(group => group.Key, StringComparer.Ordinal).ToArray();
        Require(groups.Length > 0, "An execution batch must not be empty.");
        static string Escape(string value) => Regex.Replace(value, @"[\\()&|=!~]", match => "\\" + match.Value);
        var filters = groups.SelectMany(group => ExecutionScheduling.UsesRowFilters(group.Key, profile)
            ? group.Select(row => row.DisplayName).Distinct(StringComparer.OrdinalIgnoreCase).Order(StringComparer.Ordinal)
                .Select(name => $"(FullyQualifiedName={group.Key}&DisplayName={Escape(name)})")
            : new[] { $"FullyQualifiedName={group.Key}" });
        WriteRunSettings(path, string.Join('|', filters));
    }

    private static void WriteRunSettings(string path, string filter)
    {
        using var writer = XmlWriter.Create(path, new XmlWriterSettings { Indent = true });
        writer.WriteStartElement("RunSettings");
        writer.WriteStartElement("RunConfiguration");
        writer.WriteElementString("TestCaseFilter", filter);
        writer.WriteElementString("MaxCpuCount", "1");
        writer.WriteElementString("TreatNoTestsAsError", "true");
        writer.WriteEndElement();
        writer.WriteEndElement();
    }

    public static string HashFile(string path)
    {
        using var stream = File.OpenRead(path);
        return Convert.ToHexString(SHA256.HashData(stream));
    }

    public static void Require(bool condition, string message)
    {
        if (!condition) throw new InvalidDataException(message);
    }

    private static void ValidateRelativePath(string path)
        => Require(!string.IsNullOrWhiteSpace(path) && !Path.IsPathRooted(path) && !path.Contains('\\') && !path.Contains(':')
            && path.Split('/').All(part => part.Length > 0 && part is not "." and not ".."), "Artifact path must stay relative to the manifest.");

    [GeneratedRegex("\\A[0-9a-fA-F]{40}\\z", RegexOptions.CultureInvariant)]
    private static partial Regex Hex40();
    [GeneratedRegex("\\A[0-9a-fA-F]{64}\\z", RegexOptions.CultureInvariant)]
    private static partial Regex Hex64();
    [GeneratedRegex("\\A[A-Za-z_][A-Za-z0-9_+`]*(?:\\.[A-Za-z_][A-Za-z0-9_+`]*)+\\z", RegexOptions.CultureInvariant)]
    private static partial Regex MethodName();
}
