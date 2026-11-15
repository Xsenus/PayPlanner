namespace PayPlanner.Api.Services.Documents;

internal static class DocumentNumberSuffix
{
    internal static string Append(string basis, string suffix, int maximumLength)
    {
        var baseLength = Math.Min(basis.Length, maximumLength - suffix.Length);
        if (baseLength > 0 && char.IsHighSurrogate(basis[baseLength - 1])) baseLength--;
        return basis[..baseLength] + suffix;
    }
}
