using System;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;

internal static class PersonalWifi {
    internal static readonly Guid Adapter=Guid.Empty;
    internal const string Profile="";
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Connection { public int mode; public string profile; public IntPtr ssid,bssid; public int bss,flags; }
    [StructLayout(LayoutKind.Sequential)]
    struct Phy { public int index,software,hardware; }
    internal enum RadioState { Unknown, HardwareBlocked, SoftwareOff, On }
    [DllImport("wlanapi.dll")] static extern int WlanConnect(IntPtr h,ref Guid id,ref Connection c,IntPtr reserved);
    [DllImport("wlanapi.dll")] static extern int WlanOpenHandle(int version,IntPtr r,out int negotiated,out IntPtr h);
    [DllImport("wlanapi.dll")] static extern int WlanCloseHandle(IntPtr h,IntPtr r);
    [DllImport("wlanapi.dll")] static extern int WlanQueryInterface(IntPtr h,ref Guid id,int opcode,IntPtr r,out int size,out IntPtr data,out int type);
    [DllImport("wlanapi.dll")] static extern int WlanSetInterface(IntPtr h,ref Guid id,int opcode,int size,ref Phy phy,IntPtr reserved);
    [DllImport("wlanapi.dll")] static extern void WlanFreeMemory(IntPtr data);

    internal static string Inventory(CameraNetwork[] rows) {
        return new JavaScriptSerializer().Serialize(rows.GroupBy(r=>r.Adapter).Select(g=>new {
            adapter=g.Key.ToString("D"), label=g.First().Label,
            profiles=g.Where(r=>!String.IsNullOrWhiteSpace(r.Profile)).Select(r=>r.Profile).Distinct(StringComparer.Ordinal).ToArray(),
            connectedProfile=g.Where(r=>r.Refusal==null).Select(r=>r.Profile).SingleOrDefault(),
            ssid=g.Where(r=>r.Refusal==null).Select(r=>r.ActiveSsid).SingleOrDefault(),
            problem=g.Select(r=>r.Problem).FirstOrDefault(s=>s!=null)
        }).ToArray());
    }

    static bool TryRequest(Guid id,string profile) {
        IntPtr h,p; int v,n,t;
        WindowsCameraNetworks.Check(WlanOpenHandle(2,IntPtr.Zero,out v,out h));
        try {
            // Inventory only reports an active profile when connected. Do not
            // interpret an associating, disconnecting or unknown state as idle.
            WindowsCameraNetworks.Check(WlanQueryInterface(h,ref id,6,IntPtr.Zero,out n,out p,out t));
            int state;
            try { state = n==4 ? Marshal.ReadInt32(p) : -1; }
            finally { WlanFreeMemory(p); }
            if(state==0 || state==1 || state==3 || state==5 || state==6 || state==7) return false;
            if(state!=4) throw new InvalidOperationException("Camera adapter is not disconnected. Retry when ready.");
            var c=new Connection { profile=profile,bss=1 };
            WindowsCameraNetworks.Check(WlanConnect(h,ref id,ref c,IntPtr.Zero));
            return true;
        } finally { WlanCloseHandle(h,IntPtr.Zero); }
    }
    internal static void Wait(Func<CameraNetwork[]> read, Action join, Func<bool> expired, Action delay) {
        WaitJoin(Adapter,Profile,read,(id,p)=>{ join(); return true; },expired,delay);
    }
    internal static CameraNetwork Wait(Guid adapter,string profile,Func<CameraNetwork[]> read,Action<Guid,string> join,Func<bool> expired,Action delay) {
        return WaitJoin(adapter,profile,read,join==null?(Func<Guid,string,bool>)null:(id,p)=>{ join(id,p); return true; },expired,delay);
    }
    internal static CameraNetwork WaitJoin(Guid adapter,string profile,Func<CameraNetwork[]> read,Func<Guid,string,bool> join,Func<bool> expired,Action delay) {
        if(adapter==Guid.Empty || String.IsNullOrWhiteSpace(profile))throw new InvalidOperationException(CameraNetwork.Missing);
        bool requested=false;
        do {
            var rows=read().Where(n=>n.Adapter==adapter).ToArray();
            var row=rows.SingleOrDefault(n=>n.Profile==profile);
            if(row==null) throw new InvalidOperationException(rows.Length==0 ? "Camera adapter unavailable." : rows[0].Problem ?? CameraNetwork.Missing);
            if(row.Problem!=null) throw new InvalidOperationException(row.Problem);
            if(row.ActiveProfile!=null && row.ActiveProfile!=profile) throw new InvalidOperationException("Another Wi-Fi network is active. Current network kept.");
            if(row.Refusal==null) return row;
            if(join==null)throw new InvalidOperationException(row.Refusal);
            if(row.ActiveProfile==null && !requested) { requested=join(adapter,profile); }
            delay();
        } while(!expired());
        throw new TimeoutException("Camera route not ready. Check camera power and retry.");
    }
    internal static CameraNetwork StartupConnect(Guid adapter,string profile,bool allowRadio,
        Func<Guid,RadioState> readRadio,Action<Guid> enableRadio,Func<CameraNetwork[]> read,
        Action<Guid,string> join,Func<bool> expired,Action delay) {
        return StartupConnectJoin(adapter,profile,allowRadio,readRadio,enableRadio,read,join==null?(Func<Guid,string,bool>)null:(id,p)=>{ join(id,p); return true; },expired,delay);
    }
    internal static CameraNetwork StartupConnectJoin(Guid adapter,string profile,bool allowRadio,
        Func<Guid,RadioState> readRadio,Action<Guid> enableRadio,Func<CameraNetwork[]> read,
        Func<Guid,string,bool> join,Func<bool> expired,Action delay) {
        if(adapter==Guid.Empty || String.IsNullOrWhiteSpace(profile))throw new InvalidOperationException(CameraNetwork.Missing);
        var state=readRadio(adapter);
        if(state==RadioState.HardwareBlocked)throw new InvalidOperationException("Camera adapter radio is hardware blocked.");
        if(state==RadioState.SoftwareOff) {
            if(!allowRadio)throw new InvalidOperationException("Camera adapter radio is off.");
            enableRadio(adapter);
            do {
                state=readRadio(adapter);
                if(state==RadioState.On)break;
                if(state==RadioState.HardwareBlocked)throw new InvalidOperationException("Camera adapter radio is hardware blocked.");
                delay();
            } while(!expired());
        }
        if(state!=RadioState.On)throw new InvalidOperationException("Camera adapter radio unavailable.");
        return WaitJoin(adapter,profile,read,join,expired,delay);
    }
    static int Main(string[] args) {
        try {
            if(Environment.GetEnvironmentVariable("LUNA_PERSONAL_WIFI")!="1" || args.Length==0) throw new InvalidOperationException("Personal launch required.");
            if(args.Length==1 && args[0]=="--inventory") {
                Console.OutputEncoding=new System.Text.UTF8Encoding(false);
                Console.WriteLine(Inventory(WindowsCameraNetworks.Read(CancellationToken.None)));return 0;
            }
            Guid adapter=Adapter;string profile=Profile;
            if(args[0]=="--startup-check" || args[0]=="--startup-join") {
                bool joinAllowed=args[0]=="--startup-join";
                bool allowRadio=joinAllowed && args.Length==4 && args[3]=="--allow-radio";
                if((args.Length!=3 && !allowRadio) || !Guid.TryParseExact(args[1],"D",out adapter) || adapter==Guid.Empty || String.IsNullOrWhiteSpace(args[2]))
                    throw new ArgumentException("Saved camera profile required.");
                // Current-connection queries can require Windows location access.
                // Check existing access only. Never ask for it during startup.
                var cap=Type.GetType("Windows.Security.Authorization.AppCapabilityAccess.AppCapability, Windows, ContentType=WindowsRuntime",true);
                var access=cap.GetMethod("Create").Invoke(null,new object[]{"location"});
                var status=cap.GetMethod("CheckAccess").Invoke(access,null).ToString();
                if(status=="UserPromptRequired")throw new InvalidOperationException("Camera network access unavailable.");
                if(!joinAllowed) {
                    CheckRadioOn(adapter);
                    var current=Wait(adapter,args[2],()=>WindowsCameraNetworks.Read(CancellationToken.None,adapter),null,()=>true,()=>{});
                    Console.WriteLine(current.LocalIPv4);return 0;
                }
                var startupTimer=Stopwatch.StartNew();
                var connected=StartupConnectJoin(adapter,args[2],allowRadio,ReadRadio,EnableRadio,
                    ()=>WindowsCameraNetworks.Read(CancellationToken.None),TryRequest,
                    ()=>startupTimer.ElapsedMilliseconds>=20000,()=>Thread.Sleep(250));
                Console.WriteLine(connected.LocalIPv4);return 0;
            }
            bool check=args[0]=="--check-camera";
            if(!check && args[0]!="--saved-camera")throw new ArgumentException("Invalid operation.");
            if(args.Length==3 && Guid.TryParseExact(args[1],"D",out adapter))profile=args[2];
            else if(args.Length!=1)throw new ArgumentException("Invalid adapter or profile.");
            var timer=Stopwatch.StartNew();
            var row=WaitJoin(adapter,profile,()=>WindowsCameraNetworks.Read(CancellationToken.None),check?(Func<Guid,string,bool>)null:TryRequest,()=>timer.ElapsedMilliseconds>=20000,()=>Thread.Sleep(250));
            Console.WriteLine(row.LocalIPv4);
            return 0;
        } catch(Exception e) { Console.Error.WriteLine(e.Message); return 1; }
    }
    static Phy[] ReadPhys(IntPtr h,Guid id) {
        IntPtr p;int n,t;
        WindowsCameraNetworks.Check(WlanQueryInterface(h,ref id,4,IntPtr.Zero,out n,out p,out t));
        try {
            int count=p==IntPtr.Zero || n<4 ? 0 : Marshal.ReadInt32(p);
            if(count<1 || count>64 || n<4+12*count)return new Phy[0];
            return Enumerable.Range(0,count).Select(i=>(Phy)Marshal.PtrToStructure(IntPtr.Add(p,4+12*i),typeof(Phy))).ToArray();
        } finally {WlanFreeMemory(p);}
    }
    static RadioState ReadRadio(Guid id) {
        IntPtr h;int v;
        WindowsCameraNetworks.Check(WlanOpenHandle(2,IntPtr.Zero,out v,out h));
        try {
            var phys=ReadPhys(h,id);
            if(phys.Any(x=>x.hardware==1 && x.software==1))return RadioState.On;
            if(phys.Length!=0 && phys.All(x=>x.hardware==2))return RadioState.HardwareBlocked;
            return phys.Any(x=>x.hardware==1 && x.software==2)?RadioState.SoftwareOff:RadioState.Unknown;
        } finally {WlanCloseHandle(h,IntPtr.Zero);}
    }
    static void EnableRadio(Guid id) {
        IntPtr h;int v;
        WindowsCameraNetworks.Check(WlanOpenHandle(2,IntPtr.Zero,out v,out h));
        try {
            foreach(var phy in ReadPhys(h,id).Where(x=>x.hardware==1 && x.software==2)) {
                var on=new Phy{index=phy.index,software=1};
                WindowsCameraNetworks.Check(WlanSetInterface(h,ref id,4,12,ref on,IntPtr.Zero));
            }
        } finally {WlanCloseHandle(h,IntPtr.Zero);}
    }
    static void CheckRadioOn(Guid id) {
        if(ReadRadio(id)!=RadioState.On)throw new InvalidOperationException("Camera adapter radio unavailable.");
    }
}
