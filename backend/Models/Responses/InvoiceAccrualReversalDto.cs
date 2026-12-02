namespace PayPlanner.Api.Models.Responses;

public sealed record InvoiceAccrualReversalDto(Guid Id, DateTime EffectiveDate, decimal Adjustment,
    decimal AccruedBefore, decimal AdjustedAccrual);
