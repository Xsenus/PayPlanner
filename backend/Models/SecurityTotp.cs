using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;
using System.Text.Json.Serialization;

namespace PayPlanner.Api.Models;

public sealed class SecurityTotp
{
    [Key, DatabaseGenerated(DatabaseGeneratedOption.None)]
    public int UserId { get; set; }

    [JsonIgnore, MaxLength(1024)]
    public string ProtectedSecret { get; set; } = string.Empty;

    [JsonIgnore, MaxLength(1024)]
    public string RecoveryHashes { get; set; } = string.Empty;

    public DateTime? SetupExpiresAt { get; set; }
    public DateTime? EnabledAt { get; set; }
    public long? LastAcceptedStep { get; set; }
    public int FailedAttempts { get; set; }
    public DateTime? LockedUntil { get; set; }

    [ConcurrencyCheck]
    public Guid Version { get; set; }
}
