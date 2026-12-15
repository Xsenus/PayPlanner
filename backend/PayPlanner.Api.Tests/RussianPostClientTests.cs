using System.Net;
using System.Text;
using System.Xml.Linq;
using Microsoft.Extensions.Options;
using PayPlanner.Api.Services.Postal;
using Xunit;

namespace PayPlanner.Api.Tests;

public sealed class RussianPostClientTests
{
    private const string Tracking = "ZZ000000000ZZ";
    private const string Login = "test<&login";
    private const string Password = "test&<password>\"";
    private const string PrivateText = "private-response-marker";
    private const string Soap = "http://www.w3.org/2003/05/soap-envelope";
    private const string Operation = "http://russianpost.org/operationhistory";
    private const string Data = "http://russianpost.org/operationhistory/data";

    [Fact]
    public async Task SendsSoap12HistoryQueryWithEscapedCredentialsInBodyOnly()
    {
        const string number = "00000000000000";
        using var http = new HttpClient(new Handler(async (request, ct) =>
        {
            Assert.Equal(HttpMethod.Post, request.Method);
            Assert.Equal("https://tracking.russianpost.ru/rtm34", request.RequestUri?.AbsoluteUri);
            Assert.Null(request.Headers.Authorization);
            Assert.Equal("application/soap+xml", request.Content?.Headers.ContentType?.MediaType);
            Assert.Equal("utf-8", request.Content?.Headers.ContentType?.CharSet);
            var envelope = XElement.Parse(await request.Content!.ReadAsStringAsync(ct));
            XNamespace soap = Soap, operation = Operation, data = Data;
            Assert.Equal(soap + "Envelope", envelope.Name);
            Assert.Empty(envelope.Element(soap + "Header")!.Elements());
            var call = Assert.Single(envelope.Element(soap + "Body")!.Elements());
            Assert.Equal(operation + "getOperationHistory", call.Name);
            Assert.Collection(call.Elements(), query =>
            {
                Assert.Equal(data + "OperationHistoryRequest", query.Name);
                Assert.Equal(number, query.Element(data + "Barcode")?.Value);
                Assert.Equal("0", query.Element(data + "MessageType")?.Value);
                Assert.Equal("RUS", query.Element(data + "Language")?.Value);
            }, authorization =>
            {
                Assert.Equal(data + "AuthorizationHeader", authorization.Name);
                Assert.Equal("1", authorization.Attribute("{http://schemas.xmlsoap.org/soap/envelope/}mustUnderstand")?.Value);
                Assert.Equal(Login, authorization.Element(data + "login")?.Value);
                Assert.Equal(Password, authorization.Element(data + "password")?.Value);
            });
            return Response(History(Record(1, 1, number: number)));
        }));

        Assert.Equal("accepted", Assert.Single(await Client(http).GetHistoryAsync(number, default)).Status);
    }

    [Theory]
    [InlineData(false, "login", "test", 15)]
    [InlineData(true, " ", "test", 15)]
    [InlineData(true, "login", "", 15)]
    [InlineData(true, "login", "test", 0)]
    [InlineData(true, "login", "test", 1441)]
    public async Task InvalidSettingsPreventNetworkAccess(bool enabled, string login, string password, int interval)
    {
        var settings = new PostalTrackingOptions { Enabled = enabled, Login = login, Password = password, IntervalMinutes = interval };
        using var http = new HttpClient(new Handler((_, _) => throw new Exception("Unexpected HTTP request")));
        Assert.False(settings.IsConfigured);
        await Assert.ThrowsAsync<InvalidOperationException>(() => Client(http, settings).GetHistoryAsync(Tracking, default));
    }

    [Fact]
    public void ConfigurationRequiresExplicitOptInAndSupportsBothIntervalBounds()
    {
        var settings = new PostalTrackingOptions { Login = Login, Password = Password };
        Assert.Equal(15, settings.IntervalMinutes);
        Assert.False(settings.IsConfigured);
        settings.Enabled = true;
        settings.IntervalMinutes = 1;
        Assert.True(settings.IsConfigured);
        settings.IntervalMinutes = 1440;
        Assert.True(settings.IsConfigured);
    }

    [Theory]
    [InlineData("1234")]
    [InlineData("АА000000000RU")]
    [InlineData("ZZ000000000ZZ\n")]
    [InlineData("12345678901234/")]
    public async Task InvalidTrackingNumberIsNotSentOrEchoed(string number)
    {
        using var http = new HttpClient(new Handler((_, _) => throw new Exception("Unexpected HTTP request")));
        var error = await Assert.ThrowsAsync<ArgumentException>(() => Client(http).GetHistoryAsync(number, default));
        Assert.DoesNotContain(number, error.Message);
    }

    [Fact]
    public async Task SortsByUtcAndUsesOnlyLocalDescriptions()
    {
        using var http = Respond(History(
            Record(3, 1, "2030-01-01T11:00:00-02:00"),
            Record(8, 2, "2030-01-01T12:00:00Z"),
            Record(1, 1, "2030-01-01T17:00:00.125+07:00"),
            Record(12, 1, "2030-01-01T12:59:59Z"),
            Record(8, 0, "2030-01-01T11:00:00.000Z")));

        var history = await Client(http).GetHistoryAsync(Tracking, default);
        Assert.Equal(new[] { "accepted", "transit", "ready", "failedAttempt", "returning" }, history.Select(x => x.Status));
        Assert.Equal(new DateTime(2030, 1, 1, 10, 0, 0, 125, DateTimeKind.Utc), history[0].OccurredAtUtc);
        Assert.Equal(new DateTime(2030, 1, 1, 13, 0, 0, DateTimeKind.Utc), history[^1].OccurredAtUtc);
        Assert.All(history, operation =>
        {
            Assert.Equal(DateTimeKind.Utc, operation.OccurredAtUtc.Kind);
            Assert.DoesNotContain(PrivateText, operation.Description);
            Assert.DoesNotContain(Tracking, operation.Description);
        });
    }

    [Fact]
    public async Task DeliveryRequiresAnExplicitRecipientOrSenderAttribute()
    {
        int[] recipient = [1, 3, 5, 6, 8, 10, 11, 12, 13, 15, 17, 18, 19, 21, 23, 25, 26, 27, 32, 34, 36];
        int[] sender = [2, 4, 7, 9, 16, 20, 22, 24, 28, 29, 30, 31, 33, 35, 37];
        using var http = Respond(History(Enumerable.Range(1, 37).Select(attribute => Record(2, attribute)).ToArray()));
        var history = await Client(http).GetHistoryAsync(Tracking, default);
        var expected = recipient.Concat(sender).Order().Select(attribute => recipient.Contains(attribute)
            ? ("delivered", "Вручено адресату") : ("returned", "Вручено отправителю"));
        Assert.Equal(expected, history.Select(x => (x.Status, x.Description)));
    }

    [Fact]
    public async Task IgnoresUnknownCodesDigitizationAndPermissionToDeliverEvenIfNameClaimsDelivery()
    {
        using var http = Respond(History(Record(2, 0), Record(2, 14), Record(2, 99), Record(43, 1), Record(48, 1), Record(999, 1)));
        Assert.Empty(await Client(http).GetHistoryAsync(Tracking, default));
    }

    [Fact]
    public async Task EmptyOperationHistoryIsValid()
    {
        using var http = Respond(History());
        Assert.Empty(await Client(http).GetHistoryAsync(Tracking, default));
    }

    [Theory]
    [InlineData("empty")]
    [InlineData("broken-xml")]
    [InlineData("soap-fault")]
    [InlineData("fault-and-data")]
    [InlineData("wrong-namespace")]
    [InlineData("wrong-record")]
    [InlineData("mixed-content")]
    [InlineData("different-number")]
    [InlineData("missing-number")]
    [InlineData("duplicate-number")]
    [InlineData("missing-attribute")]
    [InlineData("nested-code")]
    [InlineData("missing-timezone")]
    [InlineData("invalid-date")]
    [InlineData("dtd")]
    public async Task RejectsMalformedAndUnrelatedHistoryWithoutReturningAPartialResult(string scenario)
    {
        var record = Record(2, 1);
        var xml = scenario switch
        {
            "empty" => "",
            "broken-xml" => "<broken>" + PrivateText,
            "soap-fault" => $"<s:Envelope xmlns:s='{Soap}'><s:Body><s:Fault>{PrivateText}</s:Fault></s:Body></s:Envelope>",
            "fault-and-data" => History(record).Replace("<s:Body>", "<s:Body><s:Fault/>"),
            "wrong-namespace" => History(record).Replace(Data, "urn:wrong"),
            "wrong-record" => History(record).Replace("historyRecord", "otherRecord"),
            "mixed-content" => History(record, PrivateText),
            "different-number" => History(record, Record(1, 1, number: "ZZ000000001ZZ")),
            "missing-number" => History(record.Replace("Barcode", "Internum")),
            "duplicate-number" => History(record.Replace("</Barcode>", "</Barcode><Barcode>ZZ000000001ZZ</Barcode>")),
            "missing-attribute" => History(record.Replace("OperAttr", "Other")),
            "nested-code" => History(record.Replace("<Id>1</Id>", "<Id>1<Id/></Id>")),
            "missing-timezone" => History(Record(2, 1, "2030-01-01T12:00:00")),
            "invalid-date" => History(Record(2, 1, "not-a-date")),
            "dtd" => $"<!DOCTYPE s:Envelope [<!ENTITY sample '{PrivateText}'>]>" + History(record.Replace(PrivateText, "&sample;")),
            _ => throw new ArgumentOutOfRangeException(nameof(scenario))
        };
        using var http = Respond(xml);
        var error = await Assert.ThrowsAsync<InvalidDataException>(() => Client(http).GetHistoryAsync(Tracking, default));
        CheckRedaction(error);
    }

    [Theory]
    [InlineData(HttpStatusCode.TemporaryRedirect)]
    [InlineData(HttpStatusCode.Unauthorized)]
    [InlineData(HttpStatusCode.InternalServerError)]
    public async Task RejectsHttpErrorsAndDisposesResponseWithoutExposingTheReason(HttpStatusCode status)
    {
        var body = new MemoryStream(Encoding.UTF8.GetBytes(PrivateText));
        using var http = new HttpClient(new Handler((_, _) => Task.FromResult(new HttpResponseMessage(status)
        {
            ReasonPhrase = PrivateText,
            Content = new StreamContent(body)
        })));
        var error = await Assert.ThrowsAsync<HttpRequestException>(() => Client(http).GetHistoryAsync(Tracking, default));
        Assert.Equal(status, error.StatusCode);
        CheckRedaction(error);
        Assert.False(body.CanRead);
    }

    [Fact]
    public async Task RemovesSensitiveTransportDiagnostics()
    {
        using var http = new HttpClient(new Handler((_, _) => throw new HttpRequestException(Login + Password + Tracking)));
        var error = await Assert.ThrowsAsync<HttpRequestException>(() => Client(http).GetHistoryAsync(Tracking, default));
        CheckRedaction(error);
    }

    [Fact]
    public async Task RejectsOversizedBodiesWithoutContentLength()
    {
        var bytes = Encoding.UTF8.GetBytes(History(Record(2, 1)).PadRight(1024 * 1024 + 1));
        var body = new NonSeekableBody(bytes);
        using var http = Respond(body);
        await Assert.ThrowsAsync<InvalidDataException>(() => Client(http).GetHistoryAsync(Tracking, default));
        Assert.False(body.CanRead);
    }

    [Fact]
    public async Task TimeoutCoversReadingTheBodyAndDisposesIt()
    {
        var body = new StalledBody();
        using var http = Respond(body);
        http.Timeout = TimeSpan.FromMilliseconds(200);
        await Assert.ThrowsAsync<TimeoutException>(() => Client(http).GetHistoryAsync(Tracking, default));
        Assert.True(body.Started);
        Assert.False(body.CanRead);
    }

    [Fact]
    public async Task CallerCancellationRemainsCancellation()
    {
        using var cancellation = new CancellationTokenSource();
        using var http = new HttpClient(new Handler((_, ct) =>
        {
            cancellation.Cancel();
            throw new OperationCanceledException(PrivateText, ct);
        }));
        var error = await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Client(http).GetHistoryAsync(Tracking, cancellation.Token));
        Assert.Equal(cancellation.Token, error.CancellationToken);
        CheckRedaction(error);
    }

    private static void CheckRedaction(Exception error)
    {
        Assert.Null(error.InnerException);
        foreach (var marker in new[] { Login, Password, Tracking, PrivateText })
            Assert.DoesNotContain(marker, error.ToString());
    }

    private static RussianPostClient Client(HttpClient http, PostalTrackingOptions? options = null)
        => new(http, Options.Create(options ?? new PostalTrackingOptions { Enabled = true, Login = Login, Password = Password }));

    private static HttpClient Respond(string xml) => new(new Handler((_, _) => Task.FromResult(Response(xml))));
    private static HttpClient Respond(Stream stream) => new(new Handler((_, _) =>
        Task.FromResult(new HttpResponseMessage { Content = new StreamContent(stream) })));

    private static HttpResponseMessage Response(string xml)
        => new() { Content = new StringContent(xml, Encoding.UTF8, "application/soap+xml") };

    private static string History(params string[] records) => $"""
        <s:Envelope xmlns:s="{Soap}" xmlns:o="{Operation}">
          <s:Body><o:getOperationHistoryResponse>
            <OperationHistoryData xmlns="{Data}">{string.Concat(records)}</OperationHistoryData>
          </o:getOperationHistoryResponse></s:Body>
        </s:Envelope>
        """;

    private static string Record(int type, int attribute, string date = "2030-01-01T12:00:00Z", string number = Tracking) => $"""
        <historyRecord>
          <AddressParameters><OperationAddress><Description>{PrivateText}</Description></OperationAddress></AddressParameters>
          <ItemParameters><Barcode>{number}</Barcode></ItemParameters>
          <OperationParameters>
            <OperType><Id>{type}</Id><Name>Вручение</Name></OperType>
            <OperAttr><Id>{attribute}</Id><Name>Вручено адресату {PrivateText}</Name></OperAttr>
            <OperDate>{date}</OperDate>
          </OperationParameters>
          <UserParameters><Rcpn>{PrivateText}</Rcpn></UserParameters>
        </historyRecord>
        """;

    private sealed class Handler(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> send) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            => send(request, cancellationToken);
    }

    private sealed class NonSeekableBody(byte[] bytes) : MemoryStream(bytes)
    {
        public override bool CanSeek => false;
    }

    private sealed class StalledBody : MemoryStream
    {
        public bool Started { get; private set; }

        public override Task CopyToAsync(Stream destination, int bufferSize, CancellationToken cancellationToken)
        {
            Started = true;
            return Task.Delay(TimeSpan.FromSeconds(3), cancellationToken);
        }
    }
}
