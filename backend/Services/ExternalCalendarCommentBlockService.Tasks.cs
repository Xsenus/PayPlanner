using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;

namespace PayPlanner.Api.Services;

public static partial class ExternalCalendarCommentBlockService
{
    // Even an empty entry requires more than 55 characters for its v1 header.
    // The extra row tells the formatter to announce truncation.
    private const int MaxCandidatesPerTask = 129;

    internal static async Task<IReadOnlyDictionary<int, IReadOnlyCollection<TaskJournalComment>>> LoadForTasksAsync(
        PaymentContext db, IEnumerable<int> taskIds, CancellationToken cancellationToken)
    {
        var ids = taskIds.Distinct().ToArray();
        if (ids.Length == 0) return new Dictionary<int, IReadOnlyCollection<TaskJournalComment>>();

        var query = db.TaskJournalComments.AsNoTracking()
            .Where(item => ids.Contains(item.TaskJournalItemId) && item.IsExternalCalendarVisible
                && item.ExternalDeletedAt == null && item.Kind == "comment")
            .Select(item => new TaskJournalComment
            {
                Id = item.Id,
                TaskJournalItemId = item.TaskJournalItemId,
                AuthorUserId = item.AuthorUserId,
                AuthorName = item.AuthorName,
                Kind = item.Kind,
                Text = item.Text,
                IsExternalCalendarVisible = true,
                CreatedAt = item.CreatedAt,
            });
        if (ids.Length == 1)
        {
            var comments = await query.OrderBy(item => item.CreatedAt).ThenBy(item => item.Id)
                .Take(MaxCandidatesPerTask).ToArrayAsync(cancellationToken);
            return new Dictionary<int, IReadOnlyCollection<TaskJournalComment>> { [ids[0]] = comments };
        }

        var groups = await query.GroupBy(item => item.TaskJournalItemId)
            .Select(group => new
            {
                TaskId = group.Key,
                Comments = group.OrderBy(item => item.CreatedAt).ThenBy(item => item.Id)
                    .Take(MaxCandidatesPerTask).ToArray()
            }).ToListAsync(cancellationToken);
        return groups.ToDictionary(group => group.TaskId, group => (IReadOnlyCollection<TaskJournalComment>)group.Comments);
    }

    internal static ExternalCalendarCommentBlockResult BuildForTask(
        TaskJournalItem task,
        IReadOnlyCollection<TaskJournalComment> externalComments)
    {
        var lines = new List<string>
        {
            $"PayPlanner Task #{task.Id}",
            $"Объект: {task.ObjectName}",
            $"Статус: {StatusLabel(task.Status)}",
            $"Приоритет: {PriorityLabel(task.Priority)}",
        };
        if (!string.IsNullOrWhiteSpace(task.AssigneeName))
        {
            lines.Add($"Исполнитель: {task.AssigneeName}");
        }
        if (!string.IsNullOrWhiteSpace(task.Description))
        {
            lines.Add(string.Empty);
            lines.Add(task.Description.Trim());
        }
        if (!string.IsNullOrWhiteSpace(task.Result))
        {
            lines.Add(string.Empty);
            lines.Add($"Результат: {task.Result.Trim()}");
        }
        return AppendToDescription(string.Join('\n', lines), externalComments);
    }

    internal static string StatusLabel(string? status)
        => status switch
        {
            "new" => "Новая",
            "inProgress" or "in_progress" => "В работе",
            "done" => "Готово",
            "cancelled" => "Отменено",
            "onApproval" or "awaiting_approval" => "На согласовании",
            "approved" => "Согласовано",
            "revision" => "На доработке",
            _ => "Задача",
        };

    internal static string PriorityLabel(string? priority)
        => priority switch
        {
            "low" => "Низкий",
            "high" => "Высокий",
            "urgent" => "Срочно",
            _ => "Обычный",
        };

}
