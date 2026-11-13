namespace PayPlanner.Api.Models.Responses;

public sealed record ContractAttachmentDto(int Id, string FileName, int SizeBytes, string UploadedBy, DateTime UploadedAt);
