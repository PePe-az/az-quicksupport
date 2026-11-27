#if LIVE
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

internal sealed class DesktopSession : IDisposable
{
    private readonly Uri origin;
    private readonly string serverKey;
    private Process process;
    private SafeFileHandle job;
    private string directory;

    internal DesktopSession()
    {
        if (!Uri.TryCreate(ReadResource("SupportOrigin"), UriKind.Absolute, out origin)
            || origin.Scheme != Uri.UriSchemeHttps || origin.Port != 443
            || origin.AbsolutePath != "/" || origin.UserInfo.Length != 0
            || origin.Query.Length != 0 || origin.Fragment.Length != 0)
            throw new InvalidOperationException("Brak poprawnego adresu HTTPS serwera pomocy.");
        serverKey = ReadResource("SupportServerKey");
        try
        {
            if (Convert.FromBase64String(serverKey).Length != 32)
                throw new FormatException();
        }
        catch (FormatException)
        {
            throw new InvalidOperationException("Nieprawidłowy klucz serwera pomocy.");
        }
        using (var input = OpenResource("DesktopPayload"))
        using (var zip = new ZipArchive(input, ZipArchiveMode.Read))
            UsesSciter = zip.GetEntry("sciter.dll") != null || zip.GetEntry("./sciter.dll") != null;
    }

    internal bool UsesSciter { get; private set; }

    internal Uri Api(string route)
    {
        return new Uri(origin, "/api" + route);
    }

    internal bool Started { get { return process != null; } }
    internal bool Exited { get { return Started && process.HasExited; } }

    internal void Start(string peerId, string grant)
    {
        if (process != null) throw new InvalidOperationException("Sesja jest już uruchomiona.");
        if (peerId == null || !Regex.IsMatch(peerId, @"\A[1-9][0-9]{8}\z")
            || grant == null || !Regex.IsMatch(grant, @"\A[A-Za-z0-9_-]{43}\z"))
            throw new InvalidOperationException("Serwer zwrócił nieprawidłowe dane sesji.");

        var launch = new ProcessStartInfo
        {
            FileName = Path.Combine(Unpack(), "rustdesk.exe"),
            WorkingDirectory = directory,
            UseShellExecute = false,
            CreateNoWindow = true,
#if OPERATOR
            Arguments = "--connect " + peerId,
#else
            Arguments = "--server",
#endif
        };
#if OPERATOR
        launch.EnvironmentVariables["AZ_QUICKSUPPORT_ROLE"] = "operator";
#else
        launch.EnvironmentVariables["AZ_QUICKSUPPORT_ROLE"] = "receiver";
#endif
        launch.EnvironmentVariables.Remove("AZ_OPERATOR_TOKEN");
        launch.EnvironmentVariables["AZ_QUICKSUPPORT_PEER_ID"] = peerId;
        launch.EnvironmentVariables["AZ_QUICKSUPPORT_GRANT"] = grant;
        launch.EnvironmentVariables["AZ_QUICKSUPPORT_SERVER_KEY"] = serverKey;
        launch.EnvironmentVariables["AZ_QUICKSUPPORT_ID_WSS"] = WebSocket("/ws/id").AbsoluteUri;
        launch.EnvironmentVariables["AZ_QUICKSUPPORT_RELAY_WSS"] = WebSocket("/ws/relay").AbsoluteUri;

        job = CreateJobObject(IntPtr.Zero, null);
        try
        {
            if (job.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            var limits = new JobExtendedLimits();
            limits.Basic.Flags = 0x2000;
            if (!SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(JobExtendedLimits))))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            process = Process.Start(launch);
            if (process == null || !AssignProcessToJobObject(job, process.Handle))
                throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        catch
        {
            Stop();
            throw;
        }
    }

    internal void Stop()
    {
        if (job != null)
        {
            job.Dispose();
            job = null;
        }
        if (process == null) return;
        try
        {
            if (!process.HasExited && !process.WaitForExit(500))
                process.Kill();
        }
        catch (InvalidOperationException) { }
        finally
        {
            process.Dispose();
            process = null;
        }
    }

    public void Dispose()
    {
        Stop();
        if (directory == null) return;
        try { Directory.Delete(directory, true); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    private string Unpack()
    {
        if (directory != null) return directory;
        string destination = Path.Combine(Path.GetTempPath(), "AZ-QuickSupport-" + Path.GetRandomFileName());
        Directory.CreateDirectory(destination);
        try
        {
            using (var input = OpenResource("DesktopPayload"))
            using (var zip = new ZipArchive(input, ZipArchiveMode.Read))
                zip.ExtractToDirectory(destination);
            if (!File.Exists(Path.Combine(destination, "rustdesk.exe")))
                throw new InvalidOperationException("W pakiecie brakuje silnika zdalnego pulpitu.");
            directory = destination;
            return directory;
        }
        catch
        {
            try { Directory.Delete(destination, true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            throw;
        }
    }

    private Uri WebSocket(string endpoint)
    {
        return new UriBuilder(origin) { Scheme = "wss", Port = 443, Path = endpoint }.Uri;
    }

    private static Stream OpenResource(string name)
    {
        var input = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
        if (input == null) throw new InvalidOperationException("Pakiet AZ QuickSupport jest niekompletny.");
        return input;
    }

    private static string ReadResource(string name)
    {
        using (var reader = new StreamReader(OpenResource(name)))
            return reader.ReadToEnd().Trim();
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobBasicLimits
    {
        internal long PerProcessTime;
        internal long PerJobTime;
        internal uint Flags;
        internal UIntPtr MinimumWorkingSet;
        internal UIntPtr MaximumWorkingSet;
        internal uint ActiveProcessCount;
        internal UIntPtr Affinity;
        internal uint PriorityClass;
        internal uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobIoCounters
    {
        internal ulong ReadOperations;
        internal ulong WriteOperations;
        internal ulong OtherOperations;
        internal ulong ReadBytes;
        internal ulong WriteBytes;
        internal ulong OtherBytes;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JobExtendedLimits
    {
        internal JobBasicLimits Basic;
        internal JobIoCounters Io;
        internal UIntPtr ProcessMemoryLimit;
        internal UIntPtr JobMemoryLimit;
        internal UIntPtr PeakProcessMemory;
        internal UIntPtr PeakJobMemory;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateJobObject(IntPtr attributes, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref JobExtendedLimits value, uint length);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, IntPtr process);
}
#endif
