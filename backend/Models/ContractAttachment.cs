namespace PayPlanner.Api.Models;

public sealed class ContractAttachment
{
    public const int MaximumBytes = 25 * 1024 * 1024;

    public int Id { get; set; }
    public int ContractId { get; set; }
    public Guid UploadKey { get; set; }
    public string FileName { get; set; } = string.Empty;
    public string Sha256 { get; set; } = string.Empty;
    public string UploadedBy { get; set; } = string.Empty;
    public int UploadedByUserId { get; set; }
    public DateTime UploadedAt { get; set; }
    public int SizeBytes { get; set; }
    public byte[] Bytes { get; set; } = [];
}
