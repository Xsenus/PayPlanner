using System.Text.Json;
using System.Text.Json.Serialization;

namespace PayPlanner.Api.Services.Clients;

// Client forms use "" for a missing date. Only legacy document reads may
// skip a damaged value, never infer a date or persist the fallback.
internal sealed class ClientProfileDateConverter(bool allowDamagedValue = false) : JsonConverter<DateTime?>
{
    public override DateTime? Read(ref Utf8JsonReader reader, Type type, JsonSerializerOptions options)
    {
        if (reader.TokenType == JsonTokenType.String)
        {
            if (reader.TryGetDateTime(out var value)) return value;
            if (string.IsNullOrWhiteSpace(reader.GetString())) return null;
        }
        if (!allowDamagedValue) throw new JsonException("Некорректная дата в профиле клиента.");
        reader.Skip();
        return null;
    }

    public override void Write(Utf8JsonWriter writer, DateTime? value, JsonSerializerOptions options)
    {
        if (value.HasValue) writer.WriteStringValue(value.Value);
        else writer.WriteNullValue();
    }
}
