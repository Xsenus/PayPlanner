namespace PayPlanner.Api.Models.Responses;

public class ObjectAuditEventDto
{
    public int Id { get; set; }
    public string ObjectType { get; set; } = string.Empty;
    public int ObjectId { get; set; }
    public string Action { get; set; } = string.Empty;
    public string? Description { get; set; }
    [System.ComponentModel.DataAnnotations.MaxLength(32)]
    public string? SessionId { get; set; }
    public int? ActorUserId { get; set; }
    public string? ActorUserName { get; set; }
    public string? MetadataJson { get; set; }
    public DateTime CreatedAt { get; set; }
}
