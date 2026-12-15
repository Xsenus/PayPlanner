using System.Globalization;
using System.Text;
using System.Xml;
using System.Xml.Linq;
using Microsoft.Extensions.Options;

namespace PayPlanner.Api.Services.Postal;

public sealed class PostalTrackingOptions
{
    public bool Enabled { get; set; }
    public string Login { get; set; } = "";
    public string Password { get; set; } = "";
    public int IntervalMinutes { get; set; } = 15;

    public bool IsConfigured => Enabled && IntervalMinutes is >= 1 and <= 1440
        && !string.IsNullOrWhiteSpace(Login) && !string.IsNullOrWhiteSpace(Password);
}

public sealed record PostalOperation(DateTime OccurredAtUtc, string Status, string Description);

public interface IRussianPostClient
{
    Task<IReadOnlyList<PostalOperation>> GetHistoryAsync(string trackingNumber, CancellationToken cancellationToken);
}

public sealed class RussianPostClient(HttpClient http, IOptions<PostalTrackingOptions> options) : IRussianPostClient
{
    private const string Endpoint = "https://tracking.russianpost.ru/rtm34";
    private const int MaxResponseBytes = 1024 * 1024;
    private static readonly XNamespace Soap = "http://www.w3.org/2003/05/soap-envelope";
    private static readonly XNamespace Soap11 = "http://schemas.xmlsoap.org/soap/envelope/";
    private static readonly XNamespace Operation = "http://russianpost.org/operationhistory";
    private static readonly XNamespace Data = "http://russianpost.org/operationhistory/data";
    private static readonly string[] DateFormats = ["yyyy-MM-dd'T'HH:mm:ss.FFFFFFFzzz", "yyyy-MM-dd'T'HH:mm:ss.FFFFFFF'Z'"];

    public async Task<IReadOnlyList<PostalOperation>> GetHistoryAsync(string trackingNumber, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var settings = options.Value;
        if (!settings.IsConfigured)
            throw new InvalidOperationException("Отслеживание отправлений Почты России не настроено.");
        if (!PostalStatuses.IsTrackingNumber(trackingNumber))
            throw new ArgumentException("Некорректный трек-номер.");

        // With ResponseHeadersRead, HttpClient.Timeout alone does not cover the body.
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(http.Timeout == Timeout.InfiniteTimeSpan ? TimeSpan.FromSeconds(30) : http.Timeout);
        try
        {
            using var request = CreateRequest(trackingNumber, settings);
            using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, deadline.Token);
            response.EnsureSuccessStatusCode();
            await response.Content.LoadIntoBufferAsync(MaxResponseBytes, deadline.Token);
            using var stream = await response.Content.ReadAsStreamAsync(deadline.Token);
            var history = ParseHistory(stream, trackingNumber);
            deadline.Token.ThrowIfCancellationRequested();
            return history;
        }
        catch (Exception ex) when (ex is OperationCanceledException or TimeoutException)
        {
            cancellationToken.ThrowIfCancellationRequested();
            throw new TimeoutException("Превышено время ожидания ответа Почты России.");
        }
        catch (HttpRequestException ex) when (ex.HttpRequestError == HttpRequestError.ConfigurationLimitExceeded)
        {
            throw InvalidResponse();
        }
        catch (HttpRequestException ex)
        {
            // ReasonPhrase, SOAP faults and parser diagnostics can contain personal data.
            throw new HttpRequestException("Ошибка запроса к Почте России.", null, ex.StatusCode);
        }
        catch (IOException)
        {
            throw new HttpRequestException("Ошибка чтения ответа Почты России.");
        }
        catch (Exception ex) when (ex is XmlException or InvalidOperationException or ArgumentException or NotSupportedException)
        {
            throw InvalidResponse();
        }
    }

    private static HttpRequestMessage CreateRequest(string trackingNumber, PostalTrackingOptions settings)
    {
        // https://tracking.pochta.ru/specification/single — SOAP 1.2 with a SOAP 1.1 mustUnderstand attribute.
        var query = new XElement(Data + "OperationHistoryRequest",
            new XElement(Data + "Barcode", trackingNumber),
            new XElement(Data + "MessageType", 0),
            new XElement(Data + "Language", "RUS"));
        var authorization = new XElement(Data + "AuthorizationHeader",
            new XAttribute(Soap11 + "mustUnderstand", "1"),
            new XElement(Data + "login", settings.Login),
            new XElement(Data + "password", settings.Password));
        var envelope = new XElement(Soap + "Envelope",
            new XAttribute(XNamespace.Xmlns + "soap", Soap),
            new XAttribute(XNamespace.Xmlns + "soapenv", Soap11),
            new XAttribute(XNamespace.Xmlns + "oper", Operation),
            new XAttribute(XNamespace.Xmlns + "data", Data),
            new XElement(Soap + "Header"),
            new XElement(Soap + "Body", new XElement(Operation + "getOperationHistory", query, authorization)));

        return new HttpRequestMessage(HttpMethod.Post, Endpoint)
        {
            Content = new StringContent(envelope.ToString(SaveOptions.DisableFormatting), Encoding.UTF8, "application/soap+xml")
        };
    }

    private static IReadOnlyList<PostalOperation> ParseHistory(Stream stream, string trackingNumber)
    {
        using var reader = XmlReader.Create(stream, new XmlReaderSettings
        {
            DtdProcessing = DtdProcessing.Prohibit,
            XmlResolver = null,
            MaxCharactersInDocument = MaxResponseBytes,
            IgnoreComments = true,
            IgnoreProcessingInstructions = true
        });
        var envelope = XDocument.Load(reader).Root;
        if (envelope?.Name != Soap + "Envelope")
            throw InvalidResponse();
        var response = envelope.Elements(Soap + "Body").Single().Elements().Single();
        if (response.Name != Operation + "getOperationHistoryResponse")
            throw InvalidResponse();
        var history = response.Elements().Single();
        if (history.Name != Data + "OperationHistoryData"
            || history.Nodes().OfType<XText>().Any(text => !string.IsNullOrWhiteSpace(text.Value)))
            throw InvalidResponse();

        var result = new List<PostalOperation>();
        foreach (var record in history.Elements())
        {
            if (record.Name != Data + "historyRecord"
                || Field(record.Elements(Data + "ItemParameters").Single(), "Barcode") != trackingNumber)
                throw InvalidResponse();

            var parameters = record.Elements(Data + "OperationParameters").Single();
            if (!DateTimeOffset.TryParseExact(Field(parameters, "OperDate"), DateFormats, CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var date))
                throw InvalidResponse();

            var type = Code(parameters, "OperType");
            var attribute = Code(parameters, "OperAttr");
            if (Map(date.UtcDateTime, type, attribute) is { } operation)
                result.Add(operation);
        }

        return result.OrderBy(operation => operation.OccurredAtUtc).ToArray();
    }

    private static string Field(XElement parent, string name)
    {
        var element = parent.Elements(Data + name).Single();
        return element.HasElements ? throw InvalidResponse() : element.Value.Trim();
    }

    private static int Code(XElement parameters, string name)
        => int.TryParse(Field(parameters.Elements(Data + name).Single(), "Id"),
            NumberStyles.None, CultureInfo.InvariantCulture, out var code) ? code : throw InvalidResponse();

    private static InvalidDataException InvalidResponse() => new("Некорректный ответ Почты России.");

    // https://tracking.pochta.ru/public-api/v1.0/dictionary/operation-codes
    // Use explicit delivery attributes only. In particular, 2/14 is a handover for digitization.
    private static PostalOperation? Map(DateTime at, int type, int attribute) => (type, attribute) switch
    {
        (1, _) => new(at, "accepted", "Принято Почтой России"),
        (2, 1 or 3 or 5 or 6 or 8 or 10 or 11 or 12 or 13 or 15 or 17 or 18 or 19 or 21 or 23 or 25 or 26 or 27 or 32 or 34 or 36)
            => new(at, "delivered", "Вручено адресату"),
        (2, 2 or 4 or 7 or 9 or 16 or 20 or 22 or 24 or 28 or 29 or 30 or 31 or 33 or 35 or 37)
            => new(at, "returned", "Вручено отправителю"),
        (3, _) or (8, 41) => new(at, "returning", "Возвращается отправителю"),
        (4, _) => new(at, "transit", "Отправление досылается"),
        (5, _) or (22, _) => new(at, "failedAttempt", "Отправление не вручено"),
        (6, _) => new(at, "ready", "Отправление на хранении"),
        (8, 2 or 14 or 39) => new(at, "ready", "Прибыло в место вручения"),
        (8, 9 or 60 or 74) => new(at, "ready", "Прибыло в почтомат"),
        (8, 0 or 3 or 4) => new(at, "transit", "Сортировка отправления"),
        (8, 15 or 18) => new(at, "transit", "Передано на доставку"),
        (8, 1 or 5 or 6 or 7 or 8 or 11 or 13 or 17 or 20 or 31 or 32 or 44 or 49 or 68 or 69 or 70 or 71 or 77 or 93)
            or (9 or 10 or 29 or 31 or 32 or 33 or 61 or 66, _) => new(at, "transit", "Отправление в пути"),
        (11 or 14 or 24 or 39 or 40, _) => new(at, "transit", "Таможенная обработка"),
        (12 or 42, _) => new(at, "failedAttempt", "Неудачная попытка вручения"),
        (50 or 51, _) => new(at, "failedAttempt", "Не удалось доставить в пункт выдачи"),
        _ => null
    };
}
