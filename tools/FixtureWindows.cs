// Windows-only test fixture. No bitmap, desktop, or screen capture APIs.
// A target is a disposable browser with a random local page title and a
// browser PID obtained via the CDP pipe created for that exact fixture.
using System;
using System.Drawing;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

public static class FixtureWindows {
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int L,T,R,B; }
    delegate bool EnumCallback(IntPtr window, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool EnumWindows(EnumCallback cb, IntPtr arg);
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint mode);
    [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point point);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int mode);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    static IntPtr target;
    static Process browser;
    static string title;
    static Form cover, self;
    static string current = "none";
    static bool tracking = false;
    static int samples, failed;
    static string firstFailure;
    static long previous;
    static readonly Stopwatch watch = Stopwatch.StartNew();
    static bool Owns(IntPtr hwnd) {
        if (self != null) return hwnd == self.Handle;
        uint pid;
        if (browser == null || browser.HasExited || GetWindowThreadProcessId(hwnd, out pid)==0 || pid!=browser.Id) return false;
        var value = new StringBuilder(300);
        if (GetWindowText(hwnd, value, value.Capacity)==0) return false;
        string text = value.ToString();
        return text==title || text.StartsWith(title+" - ",StringComparison.Ordinal)
            || text.StartsWith(title+" \u2013 ",StringComparison.Ordinal);
    }
    static bool Attach(string[] args) {
        if (args.Length==1 && args[0]=="self") {
            self = Block("Local geometry check", "Flight Deck   /   Window position test");
            self.Show();
            target=self.Handle;
            return true;
        }
        int pid;
        if (args.Length!=2 || !Int32.TryParse(args[0],out pid) || !Regex.IsMatch(args[1],@"^Viator-FX-[a-f0-9]{24}$")) return false;
        title=args[1];
        browser=Process.GetProcessById(pid);
        if (browser.ProcessName!="chrome" && browser.ProcessName!="msedge") return false;
        var count=0;
        EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            if (IsWindowVisible(hwnd) && Owns(hwnd)) { count++; target=hwnd; }
            return true;
        }, IntPtr.Zero);
        return count==1;
    }
    static Form Block(string text, string caption) {
        var f=new Form();
        f.StartPosition=FormStartPosition.Manual;
        f.Bounds=new Rectangle(60,70,540,320);
        f.FormBorderStyle=FormBorderStyle.None;
        f.ShowInTaskbar=false;
        f.Text=text;
        f.BackColor=Color.FromArgb(17,35,53);
        f.Controls.Add(new Label {
            Dock=DockStyle.Fill,Text=caption,TextAlign=ContentAlignment.MiddleCenter,
            Font=new Font("Segoe UI",11),ForeColor=Color.FromArgb(148,223,212)
        });
        return f;
    }
    static void Arrange(string stage) {
        if (!Owns(target)) throw new InvalidOperationException();
        tracking=false;
        current=stage;
        var bounds=Screen.PrimaryScreen.WorkingArea;
        int left=bounds.Left+28, top=bounds.Top+26;
        int width=Math.Min(860, bounds.Width-120), height=Math.Min(640,bounds.Height-70);
        if (width<500 || height<400) throw new InvalidOperationException();
        if (stage=="foreground" || stage=="restored") {
            cover.Hide();
            ShowWindow(target,9); // SW_RESTORE
            if (!Owns(target) || !SetWindowPos(target,IntPtr.Zero,left,top,width,height,0x40)) throw new InvalidOperationException();
            SetForegroundWindow(target);
        } else {
            Rect r;
            if (!GetWindowRect(target,out r)) throw new InvalidOperationException();
            if (stage=="unfocused") {
                int space=bounds.Right-r.R-14;
                if (space<48) throw new InvalidOperationException();
                cover.Bounds=new Rectangle(r.R+5,r.T+15,Math.Min(275,space),200);
            } else if (stage=="covered" || stage=="minimized") {
                cover.Bounds=new Rectangle(r.L-12,r.T-12,r.R-r.L+24,r.B-r.T+24);
            } else throw new InvalidOperationException();
            cover.Show();
            cover.Activate();
            SetForegroundWindow(cover.Handle);
            if (stage=="minimized" && Owns(target)) ShowWindow(target,6); // SW_MINIMIZE
        }
    }
    static string Failure() {
        if (!Owns(target) || !IsWindowVisible(target)) return "fixture-unavailable";
        if (current=="minimized") return IsIconic(target) ? null : "not-minimized";
        Rect r, b;
        if (IsIconic(target) || !GetWindowRect(target,out r)) return "target-hidden";
        bool full=current=="covered", side=current=="unfocused";
        if (full || side) {
            if (!cover.Visible || IsIconic(cover.Handle) || !GetWindowRect(cover.Handle,out b)) return "cover-unavailable";
            if (GetForegroundWindow()!=cover.Handle) return "cover-not-focused";
            if (full && !(b.L<=r.L && b.T<=r.T && b.R>=r.R && b.B>=r.B)) return "incomplete-coverage";
            if (side && b.L<r.R) return "overlap";
        } else if (cover.Visible || GetForegroundWindow()!=target) return "fixture-not-focused";
        // Nine points on the intended window only. Inspect window identity, never pixel data.
        for(int i=1;i<=3;i++) for(int j=1;j<=3;j++) {
            IntPtr top=GetAncestor(WindowFromPoint(new Point(r.L+i*(r.R-r.L)/4,r.T+j*(r.B-r.T)/4)),2);
            if (top!=(full ? cover.Handle : target)) return "wrong-z-order";
        }
        return null;
    }
    static void Check() {
        if (!tracking) return;
        samples++;
        string issue=Failure();
        if (watch.ElapsedMilliseconds-previous > 700) issue="geometry-stalled";
        if (issue!=null) {failed++; firstFailure=firstFailure??issue;}
        previous=watch.ElapsedMilliseconds;
    }
    static void Reply(string value) {
        Console.WriteLine(value);
        Console.Out.Flush();
    }
    static void Dispatch(string command) {
        try {
            if (command=="quit" || command==null) {Application.ExitThread();return;}
            if (command=="begin") {
                samples=failed=0;firstFailure=null;tracking=true;previous=watch.ElapsedMilliseconds;
                Check();Reply("ok");
            } else if(command=="end") {
                Check(); tracking=false;
                Reply("checks "+samples+" "+failed+" "+(firstFailure??"valid"));
            } else {
                Arrange(command);Reply("ok");
            }
        } catch {Reply("unavailable");}
    }
    [STAThread]
    public static int Main(string[] args) {
        try {
            SetProcessDPIAware();
            Application.EnableVisualStyles();
            if (!Attach(args)) { Reply("refused"); return 2; }
            cover=Block("Local window occlusion test","FLIGHT DECK\r\n\r\nLocal fixture in progress\r\nThis test will close itself");
            var ui = new Control();
            ui.CreateControl();
            var pulse=new System.Windows.Forms.Timer();
            pulse.Interval=90; pulse.Tick+=(s,e)=>Check();pulse.Start();
            var reader=new Thread(delegate() {
                try {
                    while (true) {
                        string line=Console.ReadLine();
                        ui.BeginInvoke((Action<string>)Dispatch,line);
                        if (line==null || line=="quit") return;
                    }
                } catch { Environment.Exit(3); }
            });
            reader.IsBackground=true;reader.Start();
            Reply("ready");
            Application.Run();
            pulse.Dispose();
            ui.Dispose();
            return 0;
        } catch { Reply("unavailable");return 1; }
        finally {
            if(cover!=null) cover.Dispose();
            if(self!=null) self.Dispose();
            if(browser!=null) browser.Dispose();
        }
    }
}
