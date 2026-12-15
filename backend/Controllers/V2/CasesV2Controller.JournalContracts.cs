using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Postal;

namespace PayPlanner.Api.Controllers.V2;

public partial class CasesV2Controller
{
    public record JournalFields
    {
        public DateTime OccurredAt { get; init; }
        public string? Status { get; init; }
        public string? Note { get; init; }
        public int? DocumentId { get; init; }
        public string? Direction { get; init; }
        public string? ItemType { get; init; }
        public string? Correspondent { get; init; }
        public string? TrackingNumber { get; init; }
        public string? Subject { get; init; }
        public string? ProceedingNumber { get; init; }
        public string? Department { get; init; }
        public string? Debtor { get; init; }
        public string? Officer { get; init; }
        public decimal? Amount { get; init; }
        public decimal? Balance { get; init; }
        public string? Action { get; init; }
    }

    public sealed record JournalRow : JournalFields
    {
        public int Id { get; init; }
        public int EntryId { get; init; }
        public int Version { get; init; }
        public DateTime CreatedAt { get; init; }
        public required string AuthorName { get; init; }
        public string? DocumentName { get; init; }
        [JsonIgnore(Condition = JsonIgnoreCondition.Never)]
        public bool TrackingPaused { get; init; }
    }

    public sealed record JournalPage(IReadOnlyList<JournalRow> Items, int Total, int Page, int PageSize, bool AllEvents = false,
        bool TrackingAvailable = false);

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    public sealed record JournalCommand : JournalFields
    {
        public Guid OperationId { get; init; }
        public int? EntryId { get; init; }
        public int? ExpectedVersion { get; init; }

        // Omission preserves both the current mode and the request hashes of earlier clients.
        [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
        public bool? TrackingPaused { get; init; }

        internal JournalCommand Normalize() => this with
        {
            TrackingNumber = TrackingNumber?.Any(c => !char.IsAscii(c) && !char.IsWhiteSpace(c)) == true
                ? TrackingNumber : Number(NormalizeOptional(TrackingNumber)),
            Subject = NormalizeOptional(Subject),
            Correspondent = NormalizeOptional(Correspondent),
            ProceedingNumber = NormalizeOptional(ProceedingNumber),
            Department = NormalizeOptional(Department),
            Debtor = NormalizeOptional(Debtor),
            Officer = NormalizeOptional(Officer),
            Action = NormalizeOptional(Action),
            Note = NormalizeOptional(Note)
        };

        private static string? Number(string? value) => value == null
            ? null : string.Concat(value.Where(ch => !char.IsWhiteSpace(ch))).ToUpperInvariant();

        internal string? NumberKey => TrackingNumber ?? Number(ProceedingNumber);

        internal string? Error(string kind)
        {
            if (OperationId == Guid.Empty || EntryId.HasValue != ExpectedVersion.HasValue
                || EntryId is <= 0 || ExpectedVersion is <= 0 or int.MaxValue)
                return "Обновите журнал и повторите сохранение.";
            if (OccurredAt == default || OccurredAt.Kind != DateTimeKind.Utc)
                return "Укажите дату и время события в UTC.";
            if (DocumentId is <= 0 || Note is { Length: > 1000 })
                return "Проверьте документ и длину примечания (до 1000 символов).";
            if (TrackingPaused.HasValue &&
                (kind != "postal" || !EntryId.HasValue || Status == null || !PostalStatuses.Active.Contains(Status)))
                return "Изменить отслеживание можно только у незавершённого отслеживаемого отправления.";
            if (!IsJournalStatus(kind, Status))
                return "Выберите статус записи.";
            if (new[] { TrackingNumber, Subject, Correspondent, ProceedingNumber, Department, Debtor, Officer, Action, Note }
                .Any(value => value?.Contains('\0') == true))
                return "В тексте записи есть недопустимые символы.";

            if (kind == "postal")
            {
                if (ProceedingNumber != null || Department != null || Debtor != null || Officer != null
                    || Amount != null || Balance != null || Action != null)
                    return "Поля исполнительного производства не относятся к почтовому отправлению.";
                var tracked = PostalStatuses.IsTracked(Status);
                if ((Direction is not ("incoming" or "outgoing") && !(tracked && Direction == "unspecified"))
                    || (ItemType is not ("letter" or "packet") && !(tracked && ItemType == "unspecified")))
                    return "Выберите направление и вид отправления.";
                if (Correspondent is { Length: > 250 } || Subject is { Length: > 500 }
                    || (!tracked && (Correspondent == null || Subject == null)))
                    return "Заполните отправителя или получателя (до 250 символов) и тему (до 500 символов).";
                if ((tracked || TrackingNumber != null) && !PostalStatuses.IsTrackingNumber(TrackingNumber))
                    return "Трек-номер должен содержать 14 цифр или две буквы, девять цифр и две латинские буквы.";
                if (Status is "received" or "error" && Note == null)
                    return "Укажите в примечании основание получения или описание ошибки.";
            }
            else
            {
                if (Direction != null || ItemType != null || Correspondent != null || TrackingNumber != null || Subject != null)
                    return "Почтовые поля не относятся к исполнительному производству.";
                if (ProceedingNumber is null or { Length: > 80 } || Department is null or { Length: > 300 }
                    || Debtor is null or { Length: > 250 } || Officer is { Length: > 250 } || Action is null or { Length: > 300 })
                    return "Проверьте номер ИП, подразделение, должника, пристава и действие.";
                if (!IsValidAmount(Amount) || !IsValidAmount(Balance) || Balance > Amount)
                    return "Проверьте сумму и остаток. Остаток не может превышать сумму производства.";
                if (Status == "partial" && (Balance == 0 || Balance == Amount))
                    return "При частичном исполнении остаток должен быть больше нуля и меньше суммы производства.";
            }

            return null;

            static bool IsValidAmount(decimal? value) => value is >= 0 and <= 999999999999.99m
                && decimal.Round(value.Value, 2) == value.Value;
        }

        internal CaseJournalRevision ToRevision(int userId, string authorName) => new()
        {
            Version = (ExpectedVersion ?? 0) + 1,
            AuthorId = userId,
            AuthorName = Truncate(authorName, 256),
            CreatedAt = DateTime.UtcNow,
            OperationId = OperationId,
            RequestHash = Convert.ToHexString(SHA256.HashData(JsonSerializer.SerializeToUtf8Bytes(this))),
            OccurredAt = OccurredAt,
            Status = Status!,
            Note = Note,
            DocumentId = DocumentId,
            Direction = Direction,
            ItemType = ItemType,
            Correspondent = Correspondent,
            TrackingNumber = TrackingNumber,
            Subject = Subject,
            ProceedingNumber = ProceedingNumber,
            Department = Department,
            Debtor = Debtor,
            Officer = Officer,
            Action = Action,
            Amount = Amount,
            Balance = Balance,
            SearchText = string.Join('\n', Correspondent, TrackingNumber, Subject, ProceedingNumber, Department,
                Debtor, Officer, Action, Note).ToUpperInvariant()
        };
    }

    private static bool IsJournalStatus(string kind, string? status) => kind == "postal"
        ? status is "registered" or "sent" or "received" or "error" || PostalStatuses.IsTracked(status)
        : status is "opened" or "active" or "partial" or "terminated" or "completed";

    private static JournalRow JournalResult(CaseJournalRevision row, string? documentName) => new()
    {
        Id = row.Id,
        EntryId = row.EntryId,
        Version = row.Version,
        CreatedAt = DateTime.SpecifyKind(row.CreatedAt, DateTimeKind.Utc),
        AuthorName = row.AuthorName,
        OccurredAt = DateTime.SpecifyKind(row.OccurredAt, DateTimeKind.Utc),
        Status = PostalStatuses.DisplayStatus(row.Status),
        TrackingPaused = PostalStatuses.IsPaused(row.Status),
        Note = row.Note,
        DocumentId = documentName == null ? null : row.DocumentId,
        DocumentName = documentName,
        Direction = row.Direction,
        ItemType = row.ItemType,
        Correspondent = row.Correspondent ?? (PostalStatuses.IsTracked(PostalStatuses.DisplayStatus(row.Status)) ? "" : null),
        TrackingNumber = row.TrackingNumber,
        Subject = row.Subject ?? (PostalStatuses.IsTracked(PostalStatuses.DisplayStatus(row.Status)) ? "" : null),
        ProceedingNumber = row.ProceedingNumber,
        Department = row.Department,
        Debtor = row.Debtor,
        Officer = row.Officer,
        Action = row.Action,
        Amount = row.Amount,
        Balance = row.Balance
    };
}
