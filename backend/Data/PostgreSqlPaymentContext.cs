using Microsoft.EntityFrameworkCore;
using Microsoft.AspNetCore.Http;
using PayPlanner.Api.Services;

namespace PayPlanner.Api.Data;

public sealed class PostgreSqlPaymentContext : PaymentContext
{
    public PostgreSqlPaymentContext(
        DbContextOptions<PostgreSqlPaymentContext> options,
        IHttpContextAccessor? httpContextAccessor = null,
        bool useObjectAuditModel = true,
        IClientPassportEncryptionDualWriteService? clientPassportEncryption = null)
        : base(options, httpContextAccessor, useObjectAuditModel, clientPassportEncryption)
    {
    }
}
