using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Data;
using PayPlanner.Api.Models;
using PayPlanner.Api.Services.Security;

namespace PayPlanner.Api.Hubs;

[Authorize]
public sealed class NotesHub : Hub
{
    public const string Path = "/hubs/notes";
    public const string BoardChangedEvent = "stickyNoteBoardChanged";

    private readonly PaymentContext _db;
    private readonly TimeProvider _clock;

    public NotesHub(PaymentContext db, TimeProvider? clock = null)
    {
        _db = db;
        _clock = clock ?? TimeProvider.System;
    }

    public static string BoardGroup(int boardId) => $"sticky-notes:board:{boardId}";
    public static string UserGroup(int userId) => RealtimeSessionGroups.Name(userId, 0, null);

    public override async Task OnConnectedAsync()
    {
        var membership = await GetMembershipAsync();
        if (membership is null)
        {
            Context.Abort();
            return;
        }

        await Groups.AddToGroupAsync(Context.ConnectionId, membership.Value.Group, Context.ConnectionAborted);
        await base.OnConnectedAsync();
    }

    public async Task JoinBoard(int boardId)
    {
        if (boardId <= 0)
        {
            return;
        }

        var membership = await GetMembershipAsync();
        if (membership is null)
        {
            Context.Abort();
            return;
        }
        var userId = membership.Value.UserId;

        var canViewBoard = await _db.StickyNoteBoards
            .AsNoTracking()
            .AnyAsync(board =>
                board.Id == boardId
                && !board.IsArchived
                && (board.Visibility == StickyNoteBoardVisibility.Shared
                    || board.OwnerUserId == userId
                    || board.Members.Any(member => member.UserId == userId)),
                Context.ConnectionAborted);

        if (!canViewBoard)
        {
            return;
        }

        await Groups.AddToGroupAsync(Context.ConnectionId, BoardGroup(boardId), Context.ConnectionAborted);
    }

    public Task LeaveBoard(int boardId)
    {
        if (boardId <= 0)
        {
            return Task.CompletedTask;
        }

        return Groups.RemoveFromGroupAsync(Context.ConnectionId, BoardGroup(boardId));
    }

    private Task<RealtimeSessionGroups.Membership?> GetMembershipAsync()
        => RealtimeSessionGroups.ConnectionAsync(_db, Context.User, true, _clock.GetUtcNow().UtcDateTime,
            Context.ConnectionAborted);
}
