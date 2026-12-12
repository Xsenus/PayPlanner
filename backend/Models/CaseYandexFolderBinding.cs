namespace PayPlanner.Api.Models;

public sealed class CaseYandexFolderBinding
{
    public int ClientCaseId { get; init; }
    public string ConnectionId { get; set; } = string.Empty;
    public string AccountUid { get; set; } = string.Empty;
    public string FolderPath { get; set; } = string.Empty;
    public Guid Version { get; set; }
}
