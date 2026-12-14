using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using PayPlanner.Api.Services;
using QRCoder;

namespace PayPlanner.Api.Controllers;

public sealed partial class SecurityController
{
    [HttpPost("verify"), AllowAnonymous, EnableRateLimiting(AuthRateLimitPolicies.LoginPolicy), RequestSizeLimit(2048)]
    public async Task<IActionResult> Verify(Verification input, [FromServices] AuthService auth, CancellationToken ct)
    {
        if (string.IsNullOrEmpty(input.Challenge) || string.IsNullOrWhiteSpace(input.Code) || input.Code.Length > 80)
            return Error("Укажите код подтверждения.");
        var challenge = await _security.ResolveChallenge(input.Challenge, ct);
        if (challenge == null) return Unauthorized();
        if (!await _totp.VerifyAsync(challenge.UserId, input.Code, ct))
        {
            await _security.Failed(challenge.UserId, "Второй фактор не подтверждён", ct);
            return Error("Код неверен, уже использован либо ввод временно заблокирован.");
        }
        var result = await auth.CompleteSecondFactorAsync(challenge, input.Challenge, ct);
        return result == null ? Unauthorized() : Ok(result);
    }

    [HttpPost("totp/begin"), EnableRateLimiting(AuthRateLimitPolicies.LoginPolicy)]
    public async Task<IActionResult> BeginTotp(CancellationToken ct)
    {
        if (!IsFresh(await Current(ct))) return Reauthenticate();
        string secret;
        try { secret = await _totp.BeginAsync(ActorId, ct); }
        catch (InvalidOperationException) { return Error("Настройка недоступна. Проверьте состояние второго фактора."); }
        var label = Uri.EscapeDataString($"PayPlanner:Сотрудник {ActorId}");
        var uri = $"otpauth://totp/{label}?secret={secret}&issuer=PayPlanner&algorithm=SHA1&digits=6&period=30";
        using var qr = QRCodeGenerator.GenerateQrCode(uri, QRCodeGenerator.ECCLevel.M);
        using var png = new PngByteQRCode(qr);
        return Ok(new { secret, qrCode = "data:image/png;base64," + Convert.ToBase64String(png.GetGraphic(5)) });
    }

    [HttpPost("totp/enable"), EnableRateLimiting(AuthRateLimitPolicies.LoginPolicy), RequestSizeLimit(1024)]
    public Task<IActionResult> EnableTotp(CodeRequest input, CancellationToken ct) => Toggle(input.Code, true, ct);

    [HttpPost("totp/disable"), EnableRateLimiting(AuthRateLimitPolicies.LoginPolicy), RequestSizeLimit(1024)]
    public Task<IActionResult> DisableTotp(CodeRequest input, CancellationToken ct) => Toggle(input.Code, false, ct);

    private async Task<IActionResult> Toggle(string code, bool enable, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(code) || code.Length > 80) return Error("Укажите код подтверждения.");
        await using var tx = await _db.Database.BeginTransactionAsync(ct);
        if (!await _security.LockUser(ActorId, ct)) return Unauthorized();
        var current = await Current(ct);
        if (!IsFresh(current)) return Reauthenticate();
        var prefs = await _security.Preferences(ActorId, ct);
        if (!enable && prefs.EnforcedTotp) return Error("Второй фактор обязателен для вашей учётной записи.", 403);
        string[]? recovery = null;
        bool accepted;
        try
        {
            if (enable)
            {
                recovery = await _totp.EnableAsync(ActorId, code, ct);
                accepted = recovery != null;
            }
            else
                accepted = await _totp.DisableAsync(ActorId, code, ct);
        }
        catch (InvalidOperationException) { return Error("Настройка устарела. Начните заново."); }
        if (!accepted)
        {
            await _security.Failed(ActorId, "Изменение второго фактора не подтверждено", ct);
            await tx.CommitAsync(ct);
            return Error("Код неверен, уже использован либо ввод временно заблокирован.");
        }

        // Invalidate every legacy JWT and other sessions while preserving the current, confirmed one.
        prefs.RequireSession = true;
        Track(prefs);
        await _security.EndOthers(ActorId, current!.Id, "totp", ct);
        await _db.SecurityChallenges.Where(x => x.UserId == ActorId).ExecuteDeleteAsync(ct);
        _security.Record(ActorId, "totp", enable ? "Второй фактор подключён" : "Второй фактор отключён", current);
        await _db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return enable ? Ok(new { recoveryCodes = recovery }) : NoContent();
    }
}
