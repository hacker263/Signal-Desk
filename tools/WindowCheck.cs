using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class FlightSession {
    [DllImport("wtsapi32.dll", EntryPoint="WTSQuerySessionInformationW")]
    private static extern bool Query(IntPtr server, int session, int key, out IntPtr data, out int size);
    [DllImport("wtsapi32.dll")]
    private static extern void WTSFreeMemory(IntPtr data);
    [DllImport("user32.dll")]
    private static extern IntPtr OpenInputDesktop(int flags, bool inherit, int access);
    [DllImport("user32.dll")]
    private static extern bool CloseDesktop(IntPtr desk);
    [DllImport("user32.dll", EntryPoint="GetUserObjectInformationW", CharSet=CharSet.Unicode)]
    private static extern bool Info(IntPtr desk, int index, StringBuilder data, int bytes, out int size);
    [DllImport("user32.dll")]
    private static extern IntPtr GetThreadDesktop(int thread);
    [DllImport("kernel32.dll")]
    private static extern int GetCurrentThreadId();
    private static string Name(IntPtr desk) {
        int bytes;
        StringBuilder b = new StringBuilder(256);
        return desk != IntPtr.Zero && Info(desk, 2, b, b.Capacity * 2, out bytes) ? b.ToString() : null;
    }
    private static readonly int own = Process.GetCurrentProcess().SessionId;
    private static string BasicState() {
        IntPtr data; int size;
        // WTSConnectState is available in restricted Windows sessions where
        // extended metadata is denied. The input-desktop check is still required.
        if (!Query(IntPtr.Zero, -1, 8, out data, out size)) return "unknown";
        try {
            if (size < 4) return "unknown";
            return Marshal.ReadInt32(data) == 0 ? "connected" : "disconnected";
        } finally { WTSFreeMemory(data); }
    }
    private static string Connection() {
        IntPtr data; int size;
        if (!Environment.UserInteractive || own == 0) return "noninteractive";
        // WTSSessionInfoEx level 1. Its union starts on an 8-byte boundary
        // (LARGE_INTEGER). Verify size, level and our SessionId before use.
        // Only inspect numeric session, connection and lock fields.
        if (!Query(IntPtr.Zero, -1, 25, out data, out size)) return BasicState();
        try {
            if (size < 20 || Marshal.ReadInt32(data) != 1 ||
                Marshal.ReadInt32(data, 8) != own) return "unknown";
            if (Marshal.ReadInt32(data, 12) != 0) return "disconnected";
            int flags = Marshal.ReadInt32(data, 16);
            if (flags == 0) return "locked";
            if (flags != 1) return "unknown";
        } finally { WTSFreeMemory(data); }
        return "unlocked";
    }
    public static string Status() {
        string state = Connection();
        if (state != "connected" && state != "unlocked") return state;
        IntPtr input = OpenInputDesktop(0, false, 1); // DESKTOP_READOBJECTS
        if (input == IntPtr.Zero) return "protected";
        try {
            string name = Name(input);
            return name != null && name == Name(GetThreadDesktop(GetCurrentThreadId()))
                ? (state == "connected" ? "active-basic" : "active") : "protected";
        } finally { CloseDesktop(input); }
    }
    public static void Main(string[] args) {
        Process owner = args.Length == 0 ? null : Process.GetProcessById(Int32.Parse(args[0]));
        do {
            string signal = Status();
            Console.WriteLine("{0} {1}", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), signal);
            if (owner == null) return;
            System.Threading.Thread.Sleep(1000);
        } while (!owner.HasExited);
    }
}
