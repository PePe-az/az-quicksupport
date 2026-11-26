using System;
using System.Collections.Generic;
using System.Drawing;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Reflection;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
#if LIVE
        System.Net.ServicePointManager.SecurityProtocol = System.Net.SecurityProtocolType.SystemDefault;
        try { Application.Run(new SupportForm()); }
        catch (InvalidOperationException error)
        {
            MessageBox.Show(error.Message, "AZ QuickSupport", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
#else
        Application.Run(new SupportForm());
#endif
    }
}

internal sealed class SupportForm : Form
{
#if OPERATOR
    private const string AppTitle = "AZ QuickSupport";
#if !LIVE
    private const string Endpoint = "http://127.0.0.1:8081";
#endif
#else
    private const string AppTitle = "AZ Serwis — Zdalna pomoc";
#if !LIVE
    private const string Endpoint = "http://127.0.0.1:8080";
#endif
#endif

    private readonly HttpClient http = new HttpClient(new HttpClientHandler
    {
        AllowAutoRedirect = false,
#if LIVE
        UseProxy = true
#else
        UseProxy = false
#endif
    }) { Timeout = TimeSpan.FromSeconds(6) };
    private readonly JavaScriptSerializer json = new JavaScriptSerializer();
    private readonly Label status = new Label();
    private readonly TextBox code = new TextBox();
    private readonly Button main = new Button();
    private readonly Button cancel = new Button();
#if OPERATOR
    private string sessionId;
#else
    private string receiverGrant;
#endif
#if OPERATOR || LIVE
    private readonly Timer poll = new Timer { Interval = 2000 };
    private bool busy;
#endif
#if LIVE
    private readonly DesktopSession desktop = new DesktopSession();
    private bool closing;
    private bool polling;
#if OPERATOR
    private bool receiverReady;
#endif
#endif

    internal SupportForm()
    {
#if LIVE
        Text = AppTitle;
#else
        Text = AppTitle + " — podgląd lokalny";
#endif
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Font;
        Font = new Font("Segoe UI", 10f);
        BackColor = Color.FromArgb(19, 24, 32);
        ForeColor = Color.White;
        ClientSize = new Size(518, 386);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;

        var content = new TableLayoutPanel
        {
            Dock = DockStyle.Fill,
            Padding = new Padding(30, 22, 30, 20),
            ColumnCount = 1,
            RowCount = 7,
        };
        foreach (int height in new[] { 82, 42, 49, 44, 49, 44, 32 })
            content.RowStyles.Add(new RowStyle(SizeType.Absolute, height));
        var picture = new PictureBox
        {
            Width = 72, Height = 72, Anchor = AnchorStyles.Top,
            SizeMode = PictureBoxSizeMode.Zoom
        };
        using (var asset = Assembly.GetExecutingAssembly().GetManifestResourceStream("LogoAz"))
        using (var bitmap = new Bitmap(asset))
            picture.Image = new Bitmap(bitmap);
        content.Controls.Add(picture, 0, 0);

        var heading = MakeLabel(AppTitle, 20f, Color.White, FontStyle.Bold);
        content.Controls.Add(heading, 0, 1);
#if OPERATOR
        var prompt = MakeLabel("Wygeneruj kod i podaj go klientowi przez telefon.", 10f, ForeColor);
        code.ReadOnly = true;
        main.Text = "Wygeneruj kod";
#if LIVE
        main.Click += async (source, args) => await RunAction(sessionId == null ? (Func<Task>)Issue : StartDesktop);
#else
        main.Click += async (source, args) => await RunAction(Issue);
#endif
        cancel.Click += async (source, args) => await RunAction(Cancel);
        cancel.Text = "Anuluj kod";
#else
#if LIVE
        var prompt = MakeLabel("Wpisz kod od serwisanta. Wyrażając zgodę, zezwalasz na zdalne sterowanie pulpitem.", 10f, ForeColor);
#else
        var prompt = MakeLabel("Wpisz ośmiocyfrowy kod od serwisanta.", 10f, ForeColor);
#endif
        code.MaxLength = 9;
        main.Text = "Wyrażam zgodę na pomoc";
        main.Click += async (source, args) => await RunAction(Consent);
        cancel.Click += async (source, args) => await RunAction(Withdraw);
        cancel.Text = "Cofnij zgodę";
#endif
        content.Controls.Add(prompt, 0, 2);
        code.Font = new Font("Consolas", 18f);
        code.TextAlign = HorizontalAlignment.Center;
        code.BackColor = Color.FromArgb(31, 39, 51);
        code.ForeColor = Color.White;
        code.Width = 230;
        code.Anchor = AnchorStyles.Top;
        content.Controls.Add(code, 0, 3);

        var actions = new FlowLayoutPanel
        {
            AutoSize = true, Anchor = AnchorStyles.Top, WrapContents = false,
        };
        StyleButton(main, Color.FromArgb(30, 102, 178));
        StyleButton(cancel, Color.FromArgb(50, 60, 75));
        cancel.Enabled = false;
        actions.Controls.Add(main);
        actions.Controls.Add(cancel);
        content.Controls.Add(actions, 0, 4);
        AcceptButton = main;
        status.Dock = DockStyle.Fill;
        status.TextAlign = ContentAlignment.MiddleCenter;
        status.ForeColor = Color.FromArgb(174, 204, 236);
#if !LIVE
        if (Environment.GetEnvironmentVariable("AZ_PREVIEW_LAUNCHED") != "1")
        {
            main.Enabled = false;
            status.Text = "Uruchom Uruchom-podglad.cmd z rozpakowanego folderu.";
        }
#endif
        content.Controls.Add(status, 0, 5);
#if LIVE
        if (desktop.UsesSciter)
        {
            var notice = new LinkLabel
            {
                Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
                Font = new Font("Segoe UI", 8f), LinkColor = Color.FromArgb(181, 204, 230),
                Text = "This Application uses Sciter Engine (http://sciter.com/), copyright Terra Informatica Software, Inc."
            };
            notice.LinkClicked += (source, args) => System.Diagnostics.Process.Start("https://sciter.com/");
            content.Controls.Add(notice, 0, 6);
        }
#else
        content.Controls.Add(MakeLabel("Podgląd lokalny • bez funkcji zdalnego pulpitu", 9f,
            Color.FromArgb(181, 190, 203)), 0, 6);
#endif
        Controls.Add(content);
#if OPERATOR || LIVE
        poll.Tick += async (source, args) => await ReadStatus();
        poll.Start();
        FormClosed += (source, args) => poll.Dispose();
#endif
#if LIVE
        FormClosing += EndBeforeClose;
        FormClosed += (source, args) => desktop.Dispose();
#endif
        FormClosed += (source, args) => http.Dispose();
    }

    private Label MakeLabel(string text, float fontSize, Color color, FontStyle style = FontStyle.Regular)
    {
        return new Label
        {
            Dock = DockStyle.Fill, Text = text, TextAlign = ContentAlignment.MiddleCenter,
            Font = new Font("Segoe UI", fontSize, style), ForeColor = color,
        };
    }

    private static void StyleButton(Button button, Color fill)
    {
        button.AutoSize = true;
        button.FlatStyle = FlatStyle.Flat;
        button.FlatAppearance.BorderSize = 0;
        button.ForeColor = Color.White;
        button.BackColor = fill;
        button.Padding = new Padding(10, 5, 10, 5);
    }

    private async Task RunAction(Func<Task> action)
    {
#if OPERATOR || LIVE
        if (busy) return;
        busy = true;
#endif
        main.Enabled = false;
        cancel.Enabled = false;
        status.Text = "Kontakt z serwerem…";
        try
        {
            await action();
        }
        catch (HttpRequestException)
        {
            status.Text = "Serwer odrzucił operację lub jest niedostępny.";
        }
        catch (TaskCanceledException)
        {
            status.Text = "Serwer nie odpowiedział w wyznaczonym czasie.";
        }
        catch (InvalidOperationException error)
        {
            status.Text = error.Message;
        }
        finally
        {
#if OPERATOR || LIVE
            busy = false;
#endif
#if OPERATOR
            bool pending = sessionId != null;
#else
            bool pending = receiverGrant != null;
#endif
#if LIVE && OPERATOR
            main.Text = pending ? "Rozpocznij połączenie" : "Wygeneruj kod";
            main.Enabled = !pending || receiverReady;
#else
            main.Enabled = !pending;
#endif
            cancel.Enabled = pending;
        }
    }

    private async Task<Dictionary<string, object>> Post(string route, object payload)
    {
#if LIVE
        using (var request = new HttpRequestMessage(HttpMethod.Post, desktop.Api(route)))
#else
        using (var request = new HttpRequestMessage(HttpMethod.Post, Endpoint + route))
#endif
        {
#if OPERATOR
            string token = Environment.GetEnvironmentVariable("AZ_OPERATOR_TOKEN");
            if (string.IsNullOrEmpty(token))
                throw new InvalidOperationException("Brak klucza dostępu serwisanta.");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
#endif
            request.Content = new StringContent(json.Serialize(payload), Encoding.UTF8, "application/json");
            using (var response = await http.SendAsync(request))
            {
#if OPERATOR
            if (route == "/operator/status" && response.StatusCode == System.Net.HttpStatusCode.NotFound)
            {
#if LIVE
                return new Dictionary<string, object> { { "phase", "ended" } };
#else
                sessionId = null;
                code.Clear();
                main.Enabled = true;
                cancel.Enabled = false;
                throw new InvalidOperationException("Kod wygasł albo zgoda została cofnięta.");
#endif
            }
#if LIVE
            if (route == "/operator/cancel" && response.StatusCode == System.Net.HttpStatusCode.NotFound)
                return new Dictionary<string, object>();
#endif
#endif
#if LIVE && !OPERATOR
                if (route == "/withdraw" && response.StatusCode == System.Net.HttpStatusCode.Forbidden)
                    return new Dictionary<string, object>();
#endif
                response.EnsureSuccessStatusCode();
                string result = await response.Content.ReadAsStringAsync();
                return json.Deserialize<Dictionary<string, object>>(result);
            }
        }
    }

#if OPERATOR
    private async Task ReadStatus()
    {
#if LIVE
        if (busy || polling || sessionId == null) return;
        polling = true;
        var id = sessionId;
#else
        if (busy || sessionId == null) return;
        busy = true;
#endif
        try
        {
#if LIVE
            if (desktop.Exited)
            {
                await RunAction(Cancel);
                return;
            }
#endif
#if LIVE
            var result = await Post("/operator/status", new { sessionId = id });
            if (id != sessionId || busy) return;
            var phase = (string)result["phase"];
            if (phase == "ended")
            {
                desktop.Stop();
                sessionId = null;
                receiverReady = false;
                code.Clear();
                status.Text = "Kod wygasł albo zgoda została cofnięta.";
                return;
            }
            receiverReady = phase == "consented" && Equals(result["receiverRegistered"], true);
            status.Text = phase == "active" ? "Połączenie zestawione. Sprawdź okno zdalnego pulpitu."
                : phase == "starting" ? "Nawiązywanie połączenia…"
                : receiverReady ? "Klient jest gotowy. Możesz rozpocząć połączenie."
                : phase == "consented" ? "Klient potwierdził zgodę. Czekam na jego program."
                : "Kod ważny przez 10 minut.";
#else
            var result = await Post("/operator/status", new { sessionId });
            if ((string)result["phase"] == "consented")
                status.Text = "Klient potwierdził zgodę na pomoc.";
#endif
        }
        catch (InvalidOperationException error)
        {
            status.Text = error.Message;
        }
        catch (HttpRequestException)
        {
            status.Text = "Kod wygasł albo serwer jest niedostępny.";
        }
        catch (TaskCanceledException)
        {
            status.Text = "Serwer nie odpowiedział w wyznaczonym czasie.";
        }
        finally
        {
#if LIVE
            polling = false;
            if (!busy)
            {
                main.Text = sessionId == null ? "Wygeneruj kod" : "Rozpocznij połączenie";
                main.Enabled = sessionId == null || receiverReady;
                cancel.Enabled = sessionId != null;
                cancel.Text = "Zakończ";
            }
#else
            busy = false;
#endif
        }
    }

    private async Task Issue()
    {
        var result = await Post("/operator/issue", new { });
        sessionId = (string)result["sessionId"];
        code.Text = ((string)result["code"]).Insert(4, " ");
        status.Text = "Kod ważny przez 10 minut.";
    }

#if LIVE
    private async Task StartDesktop()
    {
        if (!receiverReady) return;
        receiverReady = false;
        var result = await Post("/operator/start", new { sessionId });
        await LaunchEngine(result, "operatorGrant", Cancel);
        status.Text = "Nawiązywanie połączenia…";
    }
#endif

    private async Task Cancel()
    {
#if LIVE
        desktop.Stop();
        receiverReady = false;
        var id = sessionId;
        sessionId = null;
        code.Clear();
        await Post("/operator/cancel", new { sessionId = id });
        status.Text = "Zakończono pomoc.";
#else
        await Post("/operator/cancel", new { sessionId });
        status.Text = "Kod został anulowany.";
        sessionId = null;
        code.Clear();
#endif
    }
#else
    private async Task Consent()
    {
        string candidate = code.Text.Replace(" ", "");
        if (!System.Text.RegularExpressions.Regex.IsMatch(candidate, "^[0-9]{8}$"))
            throw new InvalidOperationException("Kod musi zawierać osiem cyfr.");
        var result = await Post("/consent", new { code = candidate, confirmed = true });
        receiverGrant = (string)result["receiverGrant"];
        code.Clear();
#if LIVE
        await LaunchEngine(result, "receiverGrant", Withdraw);
        status.Text = "Zgoda przyjęta. Czekam na serwisanta.";
#else
        status.Text = "Zgoda zapisana w podglądzie lokalnym.";
#endif
    }

    private async Task Withdraw()
    {
#if LIVE
        desktop.Stop();
        var grant = receiverGrant;
        receiverGrant = null;
        await Post("/withdraw", new { receiverGrant = grant });
#else
        await Post("/withdraw", new { receiverGrant });
        receiverGrant = null;
#endif
        status.Text = "Zgoda została cofnięta.";
    }

#if LIVE
    private async Task ReadStatus()
    {
        if (busy || polling || receiverGrant == null) return;
        polling = true;
        var grant = receiverGrant;
        try
        {
            if (desktop.Exited)
            {
                await RunAction(Withdraw);
                return;
            }
            var result = await Post("/status", new { receiverGrant = grant });
            if (grant != receiverGrant) return;
            var phase = (string)result["phase"];
            status.Text = phase == "active" ? "Połączenie zestawione. Możesz zakończyć pomoc."
                : phase == "starting" ? "Nawiązywanie połączenia…"
                : "Zgoda przyjęta. Czekam na serwisanta.";
        }
        catch (HttpRequestException)
        {
            if (grant != receiverGrant) return;
            desktop.Stop();
            receiverGrant = null;
            status.Text = "Sesja wygasła albo połączenie zostało zakończone.";
        }
        catch (TaskCanceledException)
        {
            if (grant == receiverGrant)
                status.Text = "Serwer nie odpowiedział. Możesz zakończyć pomoc.";
        }
        finally
        {
            polling = false;
            if (!busy)
            {
                main.Enabled = receiverGrant == null;
                cancel.Enabled = receiverGrant != null;
            }
        }
    }
#endif
#endif

#if LIVE
    private async Task LaunchEngine(Dictionary<string, object> result, string grantKey, Func<Task> revoke)
    {
        InvalidOperationException failure;
        try
        {
            StartEngine(result, grantKey);
            return;
        }
        catch (InvalidOperationException error)
        {
            failure = error;
        }
        try { await revoke(); }
        catch (HttpRequestException) { }
        catch (TaskCanceledException) { }
        throw failure;
    }

    private void StartEngine(Dictionary<string, object> result, string grantKey)
    {
        try
        {
            desktop.Start((string)result["peerId"], (string)result[grantKey]);
        }
        catch (System.ComponentModel.Win32Exception)
        {
            throw new InvalidOperationException("Windows nie uruchomił silnika zdalnego pulpitu.");
        }
        catch (System.IO.IOException)
        {
            throw new InvalidOperationException("Nie udało się rozpakować silnika zdalnego pulpitu.");
        }
        catch (UnauthorizedAccessException)
        {
            throw new InvalidOperationException("Windows odmówił dostępu do plików silnika.");
        }
    }

    private async void EndBeforeClose(object sender, FormClosingEventArgs args)
    {
        if (closing) return;
        args.Cancel = true;
        if (busy) return;
#if OPERATOR
        if (sessionId != null) await RunAction(Cancel);
#else
        if (receiverGrant != null) await RunAction(Withdraw);
#endif
        closing = true;
        BeginInvoke((Action)Close);
    }
#endif
}
