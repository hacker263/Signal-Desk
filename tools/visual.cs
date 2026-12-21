// Built locally with the inbox .NET Framework compiler. No image files, web
// requests or Desktop Duplication. The only output is a small cue vocabulary.
using System;
using System.IO;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Threading;
using System.Management;
using System.Text;
using System.Text.RegularExpressions;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using Windows.Graphics.Capture;
using Windows.Graphics.DirectX;
using Windows.Graphics.DirectX.Direct3D11;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;

internal static class Visual {
    static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
    // OCR is only a phase cue. Never turn its glyphs into a result or an ID.
    // An O in the fractional part of a white 1.00x label is common in Windows OCR.
    static readonly Regex Number = new Regex(@"^[1-9]\d{0,8}\.[0-9O]{2}[X\u00D7]$", RegexOptions.CultureInvariant);
    static readonly Regex Waiting = new Regex(@"^WAITINGFOR(THE)?NEXTROUND[.!]*$");
    static readonly Regex Ended = new Regex(@"^(FLEWAWAY|ROUNDENDED)[.!I|]*$");
    static OcrEngine reader;
    // Local opt-in calibration view. Only the binary central lettering mask is
    // shown. The mask stays in memory, with no screenshots, titles or OCR text.
    static System.Windows.Forms.PictureBox view;
    static long shown;
    static void ShowMask(byte[] mask,int w,int h){
        if(view==null||view.IsDisposed||Now()-shown<250)return;
        shown=Now();
        var image=new System.Drawing.Bitmap(w,h,System.Drawing.Imaging.PixelFormat.Format24bppRgb);
        var bits=image.LockBits(new System.Drawing.Rectangle(0,0,w,h),System.Drawing.Imaging.ImageLockMode.WriteOnly,image.PixelFormat);
        var bytes=new byte[bits.Stride*h];
        for(int y=0;y<h;y++)for(int x=0;x<w;x++){
            int p=y*bits.Stride+x*3;
            bytes[p]=bytes[p+1]=bytes[p+2]=mask[y*w+x];
        }
        Marshal.Copy(bytes,0,bits.Scan0,bytes.Length); image.UnlockBits(bits);
        Array.Clear(bytes,0,bytes.Length);
        try{view.BeginInvoke(new Action(delegate{
            var old=view.Image;view.Image=image;if(old!=null)old.Dispose();
        }));}catch{image.Dispose();}
    }
    static void Preview(){
        var thread=new Thread(delegate(){
            using(var form=new System.Windows.Forms.Form()){
                form.Text="Flight Deck | Cue check | White lettering only";
                form.ClientSize=new System.Drawing.Size(480,235);
                form.StartPosition=System.Windows.Forms.FormStartPosition.Manual;
                form.Location=new System.Drawing.Point(8,40);
                view=new System.Windows.Forms.PictureBox();
                view.BackColor=System.Drawing.Color.Black;view.Dock=System.Windows.Forms.DockStyle.Fill;
                view.SizeMode=System.Windows.Forms.PictureBoxSizeMode.Zoom;
                form.Controls.Add(view);System.Windows.Forms.Application.Run(form);
            }
        });thread.IsBackground=true;thread.SetApartmentState(ApartmentState.STA);thread.Start();
    }
    static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }
    static void Status(string s) { Console.WriteLine(s); Console.Out.Flush(); }
    // Inbox WinMetadata is split across files. Avoid SDK-only projected
    // extensions that require a generated Windows.winmd reference assembly.
    static T Wait<T>(Windows.Foundation.IAsyncOperation<T> op) {
        long begin=Now();
        while (op.Status==Windows.Foundation.AsyncStatus.Started) {
            if (Now()-begin>2000) {op.Cancel(); throw new TimeoutException();}
            Thread.Sleep(2);
        }
        try {return op.GetResults();}
        finally {op.Close();}
    }

    // Only a large central, unambiguous white display is a flight cue. A red
    // multiplier alone, other UI and empty OCR are not end or start signals.
    static string Read(byte[] gray, int width, int height, bool red, bool rescale=true, bool native=false, bool boundaryOnly=false) {
        if (width < 80 || height < 36 || width > 640 || height > 320 ||
            gray.Length != width*height) return "unknown";
        Windows.Storage.Streams.IBuffer source;
        using (var writer=new Windows.Storage.Streams.DataWriter()) {
            writer.WriteBytes(gray); source=writer.DetachBuffer();
        }
        using (var bitmap = SoftwareBitmap.CreateCopyFromBuffer(source, BitmapPixelFormat.Gray8, width, height)) {
            var result = Wait(reader.RecognizeAsync(bitmap));
            bool ended = false, waiting = false, partner = false, provider = false;
            int flying = 0;
            foreach (var line in result.Lines) {
                if (line.Words.Count == 0) continue;
                double l = line.Words.Min(w => w.BoundingRect.Left), r = line.Words.Max(w => w.BoundingRect.Right);
                double t = line.Words.Min(w => w.BoundingRect.Top), b = line.Words.Max(w => w.BoundingRect.Bottom);
                if (Math.Abs((l + r)*0.5 - width*0.5) > width*0.2 || b-t < 9) continue;
                string text = Regex.Replace(line.Text.ToUpperInvariant(), @"\s+", "").Replace('\u0425','X');
                if (Ended.IsMatch(text)) ended = true;
                if (Waiting.IsMatch(text)) waiting = true;
                // OCR can append punctuation to the small sponsor labels.
                // Still require both whole labels, not partial/fuzzy words.
                string badge = text.TrimEnd('.', ',', ':', '!');
                if (badge == "OFFICIALPARTNERS") partner = true;
                if (badge == "SPRIBE") provider = true;
                if (Number.IsMatch(text) && b-t >= height*0.11 &&
                    Math.Abs((t+b)*0.5 - height*0.5) < height*0.24) flying++;
            }
            if (ended && !waiting) return "ended";
            if ((waiting || partner && provider) && !ended && flying == 0) return "waiting";
            if (!boundaryOnly && !red && flying == 1 && !waiting && !ended) return "flying";
            if (!rescale || width < 160 || height < 80) return "unknown";
            // A conflicting full-frame read is not made authoritative by zoom.
            if (native && ((ended && waiting) || (flying > 0 && (waiting || partner && provider)))) return "unknown";
            if (native) {
                string boundary = ReadBoundary(gray,width,height);
                if (boundary != "unknown") return boundary;
            }
            // The recognizer sometimes skips isolated glyphs at large sizes.
            // Try one smaller, inverted scale when the display is undecided.
            int sw=width*3/4, sh=height*3/4;
            var reduced=new byte[sw*sh];
            for (int y=0;y<sh;y++) for (int x=0;x<sw;x++)
                reduced[y*sw+x]=gray[(y*height/sh)*width+(x*width/sw)];
            try {
                var phase=Read(reduced,sw,sh,red,false);
                if(phase!="unknown" || red || native)return phase;
                int tw=width/2,th=height/2;
                var small=new byte[tw*th];
                for(int y=0;y<th;y++)for(int x=0;x<tw;x++)
                    small[y*tw+x]=(byte)(255-gray[(y*height/th)*width+(x*width/tw)]);
                try{return Read(small,tw,th,red,false);}
                finally{Array.Clear(small,0,small.Length);}
            }
            finally {Array.Clear(reduced,0,reduced.Length);}
        }
    }
    // Give small central labels more pixels without admitting new text or
    // using the final red multiplier as a boundary. The frame is already
    // scoped to the confirmed game window and filtered to light lettering.
    static string ReadBoundary(byte[] gray, int width, int height) {
        int left=width/5, top=height/10;
        int cw=width-2*left, ch=height-2*top;
        double factor=Math.Min(1.6,Math.Min(640.0/cw,320.0/ch));
        if (factor<=1) return "unknown";
        int sw=(int)(cw*factor), sh=(int)(ch*factor);
        var zoom=new byte[sw*sh];
        try {
            for (int y=0;y<sh;y++) for (int x=0;x<sw;x++)
                zoom[y*sw+x]=gray[(top+y*ch/sh)*width+left+x*cw/sw];
            return Read(zoom,sw,sh,false,false,false,true);
        } finally {Array.Clear(zoom,0,zoom.Length);}
    }
    static void SmallBoundarySelfTest() {
        const int w=560,h=180;
        string[] labels={"FLEW AWAY!", "WAITING FOR NEXT ROUND", "1.06X", "OFFICIAL PARTNERS,", "FLEW TODAY"};
        for (int i=0;i<labels.Length;i++) {
            var gray=new byte[w*h];
            using (var image=new System.Drawing.Bitmap(w,h))
            using (var g=System.Drawing.Graphics.FromImage(image))
            using (var font=new System.Drawing.Font("Arial",15,System.Drawing.FontStyle.Bold,System.Drawing.GraphicsUnit.Pixel))
            using (var format=new System.Drawing.StringFormat()) {
                g.Clear(System.Drawing.Color.Black);
                format.Alignment=System.Drawing.StringAlignment.Center;
                g.DrawString(labels[i],font,System.Drawing.Brushes.White,new System.Drawing.RectangleF(0,51,w,25),format);
                if (i==3) g.DrawString("SPRIBE",font,System.Drawing.Brushes.White,new System.Drawing.RectangleF(0,106,w,25),format);
                for (int y=0;y<h;y++) for(int x=0;x<w;x++) gray[y*w+x]=image.GetPixel(x,y).R;
            }
            try {Status("small "+i+" "+ReadBoundary(gray,w,h));}
            finally {Array.Clear(gray,0,gray.Length);}
        }
    }
    static void Canvas() {
        Status("ready canvas");
        string s;
        while ((s = Console.ReadLine()) != null) {
            if (s == "q") return;
            if (s.Length > 275000) return;
            var parts = s.Split(' ');
            if (parts.Length != 5) return;
            long at = long.Parse(parts[0], Inv);
            int width = int.Parse(parts[1], Inv), height = int.Parse(parts[2], Inv);
            string phase = "unknown";
            if (Math.Abs(Now()-at) <= 600) {
                var bytes = Convert.FromBase64String(parts[4]);
                try { phase = Read(bytes, width, height, parts[3] != "0"); }
                finally { Array.Clear(bytes, 0, bytes.Length); }
            }
            Status("cue " + at + " " + phase);
        }
    }
    // Local synthetic text, never a desktop screenshot. This exercises the
    // installed OCR engine and the same crop classifier as a real frame.
    static void SelfTest() {
        const int width=560, height=180;
        string[] tests={"WAITING FOR NEXT ROUND", "1.36X", "FLEW AWAY!", "", "5.32X", "1.00X", "1.07X", "5.32X"};
        for (int n=0; n<tests.Length; n++) {
            var gray=new byte[width*height]; long started=Stopwatch.GetTimestamp();
            using (var bmp=new System.Drawing.Bitmap(width,height)) {
                using (var g=System.Drawing.Graphics.FromImage(bmp))
                using (var font=new System.Drawing.Font("Arial", tests[n].Length>20 ? 24 : 49,
                    System.Drawing.FontStyle.Bold, System.Drawing.GraphicsUnit.Pixel))
                using (var format=new System.Drawing.StringFormat()) {
                    g.Clear(System.Drawing.Color.Black);
                    g.TextRenderingHint=System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                    format.Alignment=System.Drawing.StringAlignment.Center;
                    format.LineAlignment=System.Drawing.StringAlignment.Center;
                    g.DrawString(tests[n],font,System.Drawing.Brushes.White,
                        new System.Drawing.RectangleF(0,0,width,height),format);
                }
                for (int y=0; y<height; y++) for(int x=0;x<width;x++)
                    gray[y*width+x]=bmp.GetPixel(x,y).R;
            }
            try {
                string phase=Read(gray, width,height,n==4);
                long ms=1000L*(Stopwatch.GetTimestamp()-started)/Stopwatch.Frequency;
                Status("fixture "+n+" "+phase+" "+ms);
            } finally {Array.Clear(gray,0,gray.Length);}
        }
    }
    // A separate HWND path for approved Chromium windows on machines that
    // support Graphics Capture. No monitor, browser-title or foreground fallback.
    [ComImport, Guid("3628E81B-3CAC-4C60-B7F4-23CE0E0C3356"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface ICaptureFactory { IntPtr CreateForWindow(IntPtr hwnd, ref Guid iid); }
    [ComImport, Guid("5B0D3235-4DBA-4D44-865E-8F1D0E4FD04D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    unsafe interface IBufferMemory { void GetBuffer(out byte* p, out uint length); }
    [DllImport("d3d11.dll")] static extern int D3D11CreateDevice(IntPtr adapter, int type, IntPtr software, uint flags,
        IntPtr levels, uint count, uint sdk, out IntPtr device, out uint feature, out IntPtr context);
    [DllImport("d3d11.dll")] static extern int CreateDirect3D11DeviceFromDXGIDevice(IntPtr dxgi, out IntPtr device);
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int l,t,r,b; }
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int property, out Rect rect, int size);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr dpi);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int max);
    delegate bool Callback(IntPtr hwnd, IntPtr unused);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr unused);
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CommandLineToArgvW(string command, out int argc);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr ptr);

    static IDirect3DDevice Device() {
        IntPtr d = IntPtr.Zero, c = IntPtr.Zero, dx = IntPtr.Zero, w = IntPtr.Zero; uint level;
        var iid = new Guid("54EC77FA-1377-44E6-8C32-88FD5F44C84C");
        try {
            Marshal.ThrowExceptionForHR(D3D11CreateDevice(IntPtr.Zero, 1, IntPtr.Zero, 32, IntPtr.Zero, 0, 7, out d, out level, out c));
            Marshal.ThrowExceptionForHR(Marshal.QueryInterface(d, ref iid, out dx));
            Marshal.ThrowExceptionForHR(CreateDirect3D11DeviceFromDXGIDevice(dx, out w));
            return (IDirect3DDevice)Marshal.GetObjectForIUnknown(w);
        } finally {
            foreach (IntPtr p in new [] {w, dx, c, d}) if (p != IntPtr.Zero) Marshal.Release(p);
        }
    }
    static GraphicsCaptureItem Item(IntPtr hwnd) {
        var factory = (ICaptureFactory)WindowsRuntimeMarshal.GetActivationFactory(typeof(GraphicsCaptureItem));
        var iid = new Guid("79C3F95B-31F7-4EC2-A464-632EF5D30760");
        var p = factory.CreateForWindow(hwnd, ref iid);
        try { return (GraphicsCaptureItem)Marshal.GetObjectForIUnknown(p); }
        finally { Marshal.Release(p); }
    }
    static bool ProfileMatches(string cmd, string profile) {
        int count; IntPtr args = CommandLineToArgvW(cmd, out count);
        if (args == IntPtr.Zero) return false;
        try {
            int matches = 0;
            for (int i=1; i<count; i++) {
                string arg = Marshal.PtrToStringUni(Marshal.ReadIntPtr(args, i*IntPtr.Size));
                if (arg.StartsWith("--type=")) return false;
                if (!arg.StartsWith("--user-data-dir=")) continue;
                if (!String.Equals(arg, "--user-data-dir="+profile, StringComparison.OrdinalIgnoreCase)) return false;
                matches++;
            }
            return matches == 1;
        } finally { LocalFree(args); }
    }
    static uint BrowserPid(string profile) {
        uint pid = 0;
        // Do not prefilter on the raw command-line spelling: Windows may put
        // quotes around the switch value. Only the exact parsed argv can own a window.
        const string query = "SELECT ProcessId,CommandLine FROM Win32_Process WHERE (Name='chrome.exe' OR Name='msedge.exe')";
        using (var search = new ManagementObjectSearcher(query))
        using (var rows = search.Get()) foreach (ManagementObject row in rows) {
            string cmd = row["CommandLine"] as string;
            if (cmd == null || !ProfileMatches(cmd, profile)) continue;
            if (pid != 0) return 0;
            pid = (uint)row["ProcessId"];
        }
        return pid;
    }
    static string WindowReason(bool enumerationOk, int chromeWindows, int visible, bool minimized) {
        if (!enumerationOk) return "window enumeration";
        if (chromeWindows == 0) return "window missing";
        if (visible == 0) return "window hidden";
        if (visible > 1) return "window ambiguous";
        if (minimized) return "window minimized";
        return null;
    }
    static IntPtr Window(uint pid, out string reason) {
        int chromeWindows = 0, visible = 0;
        IntPtr window = IntPtr.Zero;
        bool ok = EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            uint owner; GetWindowThreadProcessId(hwnd, out owner);
            if (owner != pid) return true;
            var name = new StringBuilder(128); GetClassName(hwnd, name, 128);
            if (name.ToString() != "Chrome_WidgetWin_1") return true;
            chromeWindows++;
            if (IsWindowVisible(hwnd)) { window = hwnd; visible++; }
            return true;
        }, IntPtr.Zero);
        reason = WindowReason(ok, chromeWindows, visible, window != IntPtr.Zero && IsIconic(window));
        return reason == null ? window : IntPtr.Zero;
    }
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    static double viewportW,viewportH,pixelScale;
    static bool Fits(int width,int height){
        double overhead=height-viewportH*pixelScale;
        return Math.Abs(width-viewportW*pixelScale)<=4 && overhead>=-1 && overhead<=260*pixelScale;
    }
    static bool Eligible(uint pid, IntPtr hwnd) {
        if (hwnd==IntPtr.Zero || !IsWindowVisible(hwnd) || IsIconic(hwnd)) return false;
        uint owner; GetWindowThreadProcessId(hwnd, out owner);
        var name = new StringBuilder(128); GetClassName(hwnd, name, 128);
        Rect bounds;
        return owner==pid && name.ToString()=="Chrome_WidgetWin_1" &&
          DwmGetWindowAttribute(hwnd,9,out bounds,16)==0 && Fits(bounds.r-bounds.l,bounds.b-bounds.t);
    }
    static bool Current(uint pid, IntPtr hwnd, bool picked, Process browser) {
        if (browser.HasExited || !Eligible(pid,hwnd)) return false;
        string reason;
        return picked || Window(pid,out reason)==hwnd;
    }
    // Only remember a foreground HWND belonging to the validated recorder PID.
    // Do not list, read titles or collect pixels from other applications.
    static IntPtr PickWindow(uint pid, string lane) {
        Status("diag picker_open");
        IntPtr candidate=IntPtr.Zero, selected=IntPtr.Zero;
        using (var panel = new System.Windows.Forms.Form())
        using (var poll = new System.Windows.Forms.Timer()) {
            panel.Text="Flight Deck   /   Lane "+lane;
            panel.TopMost=true; panel.MaximizeBox=false; panel.MinimizeBox=false;
            panel.FormBorderStyle=System.Windows.Forms.FormBorderStyle.FixedDialog;
            panel.StartPosition=System.Windows.Forms.FormStartPosition.Manual;
            panel.Location=new System.Drawing.Point(16,36);
            panel.ClientSize=new System.Drawing.Size(402,183);
            panel.Font=new System.Drawing.Font("Segoe UI",10);
            var label=new System.Windows.Forms.Label {Left=16,Top=14,Width=376,Height=65,
                Text="More than one recorder window is open. Click the title bar of the restored Lane "+lane+" game window, then confirm here."};
            var state=new System.Windows.Forms.Label {Left=16,Top=84,Width=375,Height=40};
            var confirm=new System.Windows.Forms.Button {Left=16,Top=130,Width=235,Height=38,Text="Use this game window",Enabled=false};
            var cancel=new System.Windows.Forms.Button {Left=270,Top=130,Width=114,Height=38,Text="Cancel",DialogResult=System.Windows.Forms.DialogResult.Cancel};
            panel.Controls.AddRange(new System.Windows.Forms.Control[]{label,state,confirm,cancel});
            panel.AcceptButton=confirm; panel.CancelButton=cancel;
            var clock=Stopwatch.StartNew();
            poll.Interval=100;
            poll.Tick+=delegate {
                int seconds=30-(int)clock.Elapsed.TotalSeconds;
                if(seconds<=0){panel.Close();return;}
                IntPtr fg=GetForegroundWindow();
                if(fg!=panel.Handle) candidate=Eligible(pid,fg)?fg:IntPtr.Zero;
                confirm.Enabled=Eligible(pid,candidate);
                state.Text=(confirm.Enabled?"Dedicated window selected":"Select this lane's browser")+"   /   "+seconds+"s left";
            };
            confirm.Click+=delegate {
                if(Eligible(pid,candidate)) {selected=candidate;panel.Close();}
            };
            poll.Start();panel.ShowDialog();poll.Stop();
        }
        return selected;
    }
    class Permit { public long at; public double x,y,w,h,vw,vh,dpr; }
    static volatile Permit permit;
    static volatile bool finished;
    static void ReadPermits() {
        try {
            string s;
            while ((s=Console.ReadLine()) != null) {
                if (s == "q") return;
                if (s == "s") { permit=null; continue; }
                double[] a=Array.ConvertAll(s.Split(' '), v => double.Parse(v, Inv));
                if (a.Length != 8) return;
                permit = new Permit { at=(long)a[0], x=a[1], y=a[2], w=a[3], h=a[4], vw=a[5], vh=a[6], dpr=a[7] };
            }
        } catch { /* fail closed */ } finally { finished=true; }
    }
    // Extract proposals only from the already approved, filtered crop.
    static bool shapeDiagnostic, official;
    // This mask has a single purpose: corroborate the screen final while
    // an explicit end caption is present. Never infer an exit from red alone.
    static string FinalText(byte[] red, int width, int height) {
        Windows.Storage.Streams.IBuffer source;
        using(var writer=new Windows.Storage.Streams.DataWriter()){
            writer.WriteBytes(red);source=writer.DetachBuffer();
        }
        using(var bitmap=SoftwareBitmap.CreateCopyFromBuffer(source,BitmapPixelFormat.Gray8,width,height)){
            var lines=Wait(reader.RecognizeAsync(bitmap)).Lines;
            string found=null;
            foreach(var line in lines){
                if(line.Words.Count==0)continue;
                double left=line.Words.Min(w=>w.BoundingRect.Left),right=line.Words.Max(w=>w.BoundingRect.Right);
                double top=line.Words.Min(w=>w.BoundingRect.Top),bottom=line.Words.Max(w=>w.BoundingRect.Bottom);
                double cy=(top+bottom)/2/height;
                if(Math.Abs((left+right)/2/width-.5)>.11||cy<.35||cy>.85||bottom-top<height*.12)continue;
                string text=Regex.Replace(line.Text.ToUpperInvariant(),@"\s+","");
                var m=Regex.Match(text,@"^([1-9]\d{0,8}\.\d{2})[X\u00D7]$");
                if(!m.Success||found!=null)return null;
                found=m.Groups[1].Value;
            }
            return found;
        }
    }
    static void FinalTest(){
        foreach(string label in new[]{"2.34X","2.3X",""}) {
            var mask=new byte[400*140];
            using(var image=new System.Drawing.Bitmap(400,140)){
                using(var g=System.Drawing.Graphics.FromImage(image))
                using(var font=new System.Drawing.Font("Arial",44,System.Drawing.FontStyle.Bold,System.Drawing.GraphicsUnit.Pixel))
                using(var fmt=new System.Drawing.StringFormat()){
                    fmt.Alignment=fmt.LineAlignment=System.Drawing.StringAlignment.Center;
                    g.DrawString(label,font,System.Drawing.Brushes.White,new System.Drawing.RectangleF(0,0,400,140),fmt);
                }
                for(int y=0;y<140;y++)for(int x=0;x<400;x++)mask[y*400+x]=image.GetPixel(x,y).R;
            }
            Status("final "+(FinalText(mask,400,140)??"unknown"));
        }
    }
    static string reportedShapeLayout;
    static string ShapePhase(byte[] gray,int w,int h,bool wide){
        int left=(int)(w*.28),right=(int)(w*.72),rw=right-left;
        if(rw<60||h<80)return "other";
        int first=(int)(h*.20)*rw,last=(int)(h*.90)*rw,area=rw*h;
        bool[] seen=new bool[area];int[] queue=new int[area];
        int big=0,tiny=0,upper=0,lower=0,lit=0;
        var tall=new System.Collections.Generic.List<double[]>();
        double minT=1,maxT=0,minB=1,maxB=0;
        for(int k=first;k<last;k++){
            if(seen[k]||gray[(k/rw)*w+left+k%rw]<=198)continue;
            int n=1,head=0;queue[0]=k;seen[k]=true;
            int x1=rw,x2=-1,y1=h,y2=-1;
            while(head<n){
                int j=queue[head++],x=j%rw,y=j/rw;
                if(x<x1)x1=x;if(x>x2)x2=x;if(y<y1)y1=y;if(y>y2)y2=y;
                for(int m=0;m<4;m++){
                    if((m==0&&x==0)||(m==1&&x==rw-1))continue;
                    int q=j+(m==0?-1:m==1?1:m==2?-rw:rw);
                    if(q<first||q>=last||seen[q]||gray[(q/rw)*w+left+q%rw]<=198)continue;
                    seen[q]=true;queue[n++]=q;
                }
            }
            lit+=n;
            double ch=(y2-y1+1)/(double)h,cw=(x2-x1+1)/(double)rw,
                   t=y1/(double)h,b=(y2+1)/(double)h,mid=(t+b)*.5,
                   density=n/(double)area, origin=x1/(double)rw;
            if(ch>=.20&&ch<=(wide ? .48:.39)&&cw>=.025&&cw<=.25&&density>.0015&&t>=(wide ? .36:.44)&&t<=(wide ? .69:.65)){
                big++;minT=Math.Min(t,minT);maxT=Math.Max(t,maxT);
                minB=Math.Min(b,minB);maxB=Math.Max(b,maxB);
                if(wide&&tall.Count<32)tall.Add(new double[]{t,b});
            }
            if(ch>=.025&&ch<=.092&&cw>=.006&&cw<=.14&&density>.00011){
                tiny++;
                if(mid>(wide ? .34:.52)&&mid<(wide ? .50:.61)&&origin>.17&&origin<.73)upper++;
                if(!wide&&mid>.73&&mid<.86)lower++;
            }
            if(wide&&mid>.58&&mid<.81&&ch>=.028&&ch<=.14&&cw>=.008&&cw<=.14&&density>.00011)lower++;
        }
        if(wide){
            foreach(var reference in tall){
                int aligned=0;
                foreach(var item in tall)
                    if(Math.Abs(reference[0]-item[0])<.05&&Math.Abs(reference[1]-item[1])<.06)aligned++;
                if(aligned>=3)return "flying";
            }
        }else if(big>=3&&maxT-minT<.05&&maxB-minB<.06)return "flying";
        if(big==0&&upper>=7&&lower>=2&&lower<=10&&tiny>=9&&tiny<=28)return "waiting";
        return lit<Math.Max(4,area*.00034)?"dark":"other";
    }
    static unsafe string Crop(SoftwareBitmap image, Permit p, long at) {
        if (image.BitmapPixelFormat != BitmapPixelFormat.Bgra8) return "unknown";
        int w=image.PixelWidth, h=image.PixelHeight;
        int overhead=(int)Math.Round(h-p.vh*p.dpr);
        if (Math.Abs(w-p.vw*p.dpr)>4 || overhead<0 || overhead>260*p.dpr) return "unknown";
        bool wide=shapeDiagnostic&&p.w/p.h>=3.75;
        int x=(int)Math.Round((p.x+0.09*p.w)*p.dpr);
        int y=overhead+(int)Math.Round((p.y+(wide?0.10:0.18)*p.h)*p.dpr);
        int cw=(int)Math.Round(0.82*p.w*p.dpr), ch=(int)Math.Round((wide?0.72:0.64)*p.h*p.dpr);
        if (cw<80 || ch<36 || x<0 || y<0 || x+cw>w || y+ch>h) return "unknown";
        double zoom=Math.Min(1,Math.Min(640.0/cw,320.0/ch));
        int ow=(int)(cw*zoom), oh=(int)(ch*zoom);
        var gray=new byte[ow*oh]; var red=official?new byte[ow*oh]:null; int white=0;
        using (var buffer=image.LockBuffer(BitmapBufferAccessMode.Read))
        using (var reference=buffer.CreateReference()) {
            byte* data; uint length;
            ((IBufferMemory)reference).GetBuffer(out data, out length);
            var plane=buffer.GetPlaneDescription(0);
            if (plane.Stride<4*w || plane.StartIndex<0 || (long)plane.StartIndex+(long)plane.Stride*h>length) return "unknown";
            for (int j=0;j<oh;j++) {
                byte* row=data+plane.StartIndex+plane.Stride*(y+j*ch/oh)+4*x;
                for (int i=0;i<ow;i++) {
                    byte* pix=row+4*(i*cw/ow);
                    // Keep white text, suppress the red graph, aircraft and
                    // red final independently. A red number never becomes a cue.
                    int ink=Math.Min(pix[2],Math.Min(pix[0],pix[1]));
                    if(ink>185)white++;
                    if(official && i>ow*.14 && i<ow*.86 && j>oh*.22 && j<oh*.96 &&
                       pix[2]>=140 && pix[2]>pix[1]+80 && pix[2]>pix[0]+45)
                        red[j*ow+i]=255;
                    gray[j*ow+i]=(byte)Math.Max(0,Math.Min(255,(ink-104)*3));
                }
            }
        }
        try {
            ShowMask(gray,ow,oh);
            if(shapeDiagnostic) {
                string layout=wide?"shape_layout_wide":"shape_layout_standard";
                if(layout!=reportedShapeLayout){reportedShapeLayout=layout;Status("diag "+layout);}
                Status("shape "+at+" "+ShapePhase(gray,ow,oh,wide));
            }
            var phase=white<60?"unknown":Read(gray,ow,oh,false,true,true);
            if(official&&phase=="ended"){
                string value=FinalText(red,ow,oh);
                if(value!=null)return "ended "+value;
            }
            return phase;
        }
        finally { Array.Clear(gray,0,gray.Length);if(red!=null)Array.Clear(red,0,red.Length); }
    }
    static void Diagnostic(System.Collections.Generic.Dictionary<string,long> notes, string reason, long frameAt=0) {
        long now=Now(), last;
        if (notes.TryGetValue(reason,out last) && now-last<900) return;
        notes[reason]=now;
        Status("diag "+reason+(frameAt>0 ? " "+frameAt : ""));
    }
    static void Capture(string profile) {
        if (!GraphicsCaptureSession.IsSupported()) {Status("unavailable graphics"); return;}
        SetThreadDpiAwarenessContext(new IntPtr(-4));
        uint pid;
        try { pid=BrowserPid(profile); }
        catch (UnauthorizedAccessException) { throw; }
        catch {Status("unavailable profile");return;}
        if(pid==0){Status("unavailable profile");return;}
        string windowReason;
        IntPtr hwnd=Window(pid,out windowReason);
        // Browser chrome can still be opening when the timing helper starts.
        // Never pick the first of several windows or capture a minimized window.
        for (int attempt=0; hwnd==IntPtr.Zero && attempt<4 &&
             (windowReason=="window missing" || windowReason=="window hidden"); attempt++) {
            Thread.Sleep(150);
            hwnd=Window(pid,out windowReason);
        }
        var browser=Process.GetProcessById((int)pid);
        bool picked=windowReason=="window ambiguous";
        if (picked) {
            var account=File.ReadAllText(Path.Combine(profile,".flight-recorder-account")).Split(':').Last();
            hwnd=PickWindow(pid,account=="1"?"A":account=="2"?"B":"profile "+account);
            if (!Current(pid,hwnd,true,browser) || BrowserPid(profile)!=pid) {
                Status("unavailable selection");return;
            }
            Status("diag picker_confirmed");
        }
        if (hwnd == IntPtr.Zero || !Current(pid,hwnd,picked,browser)) {Status("unavailable "+(windowReason??"size")); return;}
        GraphicsCaptureItem item;
        try {item=Item(hwnd);}
        catch (UnauthorizedAccessException) {throw;}
        catch {Status("unavailable item");return;}
        int width=item.Size.Width, height=item.Size.Height;
        if (width<150 || height<80 || width>4096 || height>2160) {Status("unavailable size"); return;}
        var input = new Thread(ReadPermits); input.IsBackground=true; input.Start();
        IDirect3DDevice device;
        try {device=Device();}
        catch (UnauthorizedAccessException) {throw;}
        catch {Status("unavailable device");return;}
        using (device) {
            Direct3D11CaptureFramePool pool;
            try {pool=Direct3D11CaptureFramePool.CreateFreeThreaded(device,DirectXPixelFormat.B8G8R8A8UIntNormalized,2,item.Size);}
            catch (UnauthorizedAccessException) {throw;}
            catch {Status("unavailable pool");return;}
            using (pool) {
                GraphicsCaptureSession session;
                try {session=pool.CreateCaptureSession(item);}
                catch (UnauthorizedAccessException) {throw;}
                catch {Status("unavailable session");return;}
                using (session) {
                    var notes=new System.Collections.Generic.Dictionary<string,long>();
                    Status("ready window");
                    while (!finished && permit==null) { Diagnostic(notes,"await_permit"); Thread.Sleep(25); }
                    if (finished) return;
                    if (!Current(pid,hwnd,picked,browser)) { Diagnostic(notes,"window_changed"); return; }
                    try {session.StartCapture();}
                    catch (UnauthorizedAccessException) {throw;}
                    catch {Status("unavailable session");return;}
                    Diagnostic(notes,"capture_started");
                    long last=0;
                    while (!finished) {
                        Thread.Sleep(40);
                        Permit p=permit;
                        if (p==null || Math.Abs(Now()-p.at)>2000) { Diagnostic(notes,"permit_expired"); return; }
                        if (!Current(pid,hwnd,picked,browser)) { Diagnostic(notes,"window_changed"); return; }
                        Rect bounds;
                        if (DwmGetWindowAttribute(hwnd,9,out bounds,16)!=0 || Math.Abs(bounds.r-bounds.l-width)>4 ||
                            Math.Abs(bounds.b-bounds.t-height)>4) { Diagnostic(notes,"frame_size_changed"); return; }
                        using (var frame=pool.TryGetNextFrame()) {
                            if (frame==null) { Diagnostic(notes,"no_frame"); continue; }
                            if (frame.ContentSize.Width!=width || frame.ContentSize.Height!=height) { Diagnostic(notes,"frame_size_changed"); continue; }
                            double age=1000.0*Stopwatch.GetTimestamp()/Stopwatch.Frequency - frame.SystemRelativeTime.TotalMilliseconds;
                            if (age< -1 || age>350) { Diagnostic(notes,"frame_stale"); continue; }
                            long at=Now()-(long)Math.Max(0,age);
                            if (at-last<140 || at < p.at-250) continue;
                            last=at;
                            Diagnostic(notes,"frame_accepted",at);
                            using (var image=Wait(SoftwareBitmap.CreateCopyFromSurfaceAsync(frame.Surface))) {
                                string phase=Crop(image,p,at);
                                Diagnostic(notes,"ocr_complete");
                                if (permit!=null && Current(pid,hwnd,picked,browser)) Status("cue "+at+" "+phase);
                            }
                        }
                    }
                }
            }
        }
    }
    [MTAThread]
    static int Main(string[] args) {
        try {
            if (args.Length == 1 && args[0] == "window-selection-selftest") {
                viewportW=1200;viewportH=700;pixelScale=1.25;
                bool ok = Fits(1500,1020) && !Fits(330,200) && !Fits(1500,810) && !Fits(1500,1500) && WindowReason(false, 1, 1, false) == "window enumeration" &&
                    WindowReason(true, 0, 0, false) == "window missing" &&
                    WindowReason(true, 1, 0, false) == "window hidden" &&
                    WindowReason(true, 2, 2, true) == "window ambiguous" &&
                    WindowReason(true, 1, 1, true) == "window minimized" &&
                    WindowReason(true, 2, 1, false) == null;
                Status(ok ? "window selection pass" : "window selection fail");
                return ok ? 0 : 1;
            }
            if (args.Length == 1 && args[0] == "profile-selftest") {
                const string p = @"C:\Flight Path [5]\profiles\lane A";
                string exe = "chrome.exe ";
                bool ok = ProfileMatches(exe+"--user-data-dir=\""+p+"\"",p) &&
                    ProfileMatches(exe+"\"--user-data-dir="+p+"\"",p) &&
                    !ProfileMatches(exe+"--type=renderer --user-data-dir=\""+p+"\"",p) &&
                    !ProfileMatches(exe+"--user-data-dir=\""+p+"-other\"",p) &&
                    !ProfileMatches(exe+"--user-data-dir=\""+p+"\" --user-data-dir=\""+p+"\"",p);
                Status(ok ? "profile argv pass" : "profile argv fail");
                return ok ? 0 : 1;
            }
            if (args.Length == 1 && args[0] == "probe") {
                Status(GraphicsCaptureSession.IsSupported() ? "supported" : "unavailable graphics");
                return 0;
            }
            reader=OcrEngine.TryCreateFromLanguage(new Windows.Globalization.Language("en"));
            if (reader == null) {Status("unavailable ocr"); return 1;}
            if (args.Length==1 && args[0]=="selftest") SelfTest();
            else if (args.Length==1 && args[0]=="small-boundary-selftest") SmallBoundarySelfTest();
            else if (args.Length==1 && args[0]=="canvas") Canvas();
            else if(args.Length==1 && args[0]=="final-selftest")FinalTest();
            else if (args.Length==5 && (args[0]=="window"||args[0]=="preview"||args[0]=="shape"||args[0]=="official")) {
                viewportW=double.Parse(args[2],Inv);viewportH=double.Parse(args[3],Inv);pixelScale=double.Parse(args[4],Inv);
                if(viewportW<150||viewportH<80||pixelScale<0.5||pixelScale>5)return 2;
                official=args[0]=="official";
                shapeDiagnostic=official||args[0]=="shape";
                if(args[0]=="preview")Preview();Capture(args[1]);
            }
            else return 1;
            return 0;
        } catch (UnauthorizedAccessException) {Status("unavailable access"); return 1;}
          catch (Exception) {Status("unavailable runtime"); return 1;}
    }
}
