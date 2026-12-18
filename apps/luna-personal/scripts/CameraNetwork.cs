using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Threading;

// A profile reference is scoped to an interface GUID. Display names are not keys.
public sealed class CameraNetwork {
    public readonly Guid Adapter;
    public readonly string Label, Profile, ActiveProfile, Problem;
    public readonly bool CameraRoute;
    public readonly IPAddress LocalIPv4;
    public readonly bool Visible;
    public readonly string JoinFailure, ActiveSsid;
    internal const string Waiting="Waiting for camera Wi-Fi. Turn on the camera and keep it nearby.";
    internal const string Hardware="Wi-Fi is blocked by hardware. Enable the adapter on your PC, then try again.";
    internal const string Missing="Camera Wi-Fi profile not found.";
    public CameraNetwork(Guid adapter, string label, string profile, string active, bool route, string problem, IPAddress localIPv4=null, bool visible=false, string joinFailure=null,string activeSsid=null) {
        ActiveSsid=activeSsid;
        Visible=visible; JoinFailure=joinFailure;
        LocalIPv4=localIPv4;
        Adapter=adapter; Label=label; Profile=profile; ActiveProfile=active; CameraRoute=route; Problem=problem;
    }
    public override string ToString() { return Label + " / " + (Profile ?? "No saved profile"); }
    public bool Matches(CameraNetwork other) { return other!=null && Adapter==other.Adapter && Profile==other.Profile; }
    public string Refusal {
        get {
            if (Problem!=null) return Problem;
            if (String.IsNullOrEmpty(Profile)) return Missing;
            if (String.IsNullOrEmpty(ActiveProfile)) return JoinFailure ?? (Visible ? "Camera Wi-Fi is available. Connect in Windows, then retry." : Waiting);
            if (Profile!=ActiveProfile) return "Another Wi-Fi network is active. Current network kept.";
            if (!CameraRoute) return "Camera traffic does not use the selected adapter.";
            return LocalIPv4!=null && LocalIPv4.AddressFamily==AddressFamily.InterNetwork && !LocalIPv4.Equals(IPAddress.Any) ? null : "Selected adapter has no camera source IPv4 address.";
        }
    }
}

public static class WindowsCameraNetworks {
    [DllImport("wlanapi.dll")] static extern int WlanGetAvailableNetworkList(IntPtr handle, ref Guid id, int flags, IntPtr reserved, out IntPtr list);
    [DllImport("wlanapi.dll")] static extern int WlanOpenHandle(int version, IntPtr reserved, out int negotiated, out IntPtr handle);
    [DllImport("wlanapi.dll")] static extern int WlanCloseHandle(IntPtr handle, IntPtr reserved);
    [DllImport("wlanapi.dll")] static extern int WlanEnumInterfaces(IntPtr handle, IntPtr reserved, out IntPtr list);
    [DllImport("wlanapi.dll")] static extern int WlanGetProfileList(IntPtr handle, ref Guid id, IntPtr reserved, out IntPtr list);
    [DllImport("wlanapi.dll")] static extern int WlanQueryInterface(IntPtr handle, ref Guid id, int opcode, IntPtr reserved, out int bytes, out IntPtr data, out int type);
    [DllImport("wlanapi.dll")] static extern void WlanFreeMemory(IntPtr p);
    [DllImport("iphlpapi.dll")] static extern int GetBestInterface(uint destination, out int index);
    static readonly IntPtr Zero=IntPtr.Zero;
    static readonly IPAddress Camera=IPAddress.Parse("192.168.42.1");
    // UDP connect asks Windows for its preferred source without sending a packet.
    static IPAddress RouteSource() {
        using(var socket=new Socket(AddressFamily.InterNetwork,SocketType.Dgram,ProtocolType.Udp)) {
            socket.Connect(Camera,6666);
            return ((IPEndPoint)socket.LocalEndPoint).Address;
        }
    }
    internal static void Check(int rc) {
        if (rc==5) throw new UnauthorizedAccessException("Wi-Fi access is restricted by Windows.");
        if (rc!=0) throw new Win32Exception(rc);
    }
    internal static CameraNetwork AdapterFailure(Guid id,string label,Win32Exception error) {
        // An interface can disappear between enumeration and its WLAN queries.
        bool gone=error.NativeErrorCode==1168 || error.NativeErrorCode==1167; // NOT_FOUND / DEVICE_NOT_CONNECTED
        return new CameraNetwork(id,label,null,null,false,gone ? "Selected adapter unavailable." : "Adapter unavailable: "+error.Message);
    }
    // Native WLAN strings are fixed WCHAR[256], lists start with two DWORDs.
    static string Name(IntPtr p, int offset) { return Marshal.PtrToStringUni(IntPtr.Add(p,offset),256).Split('\0')[0]; }
    static List<string> Profiles(IntPtr h, Guid id) {
        IntPtr p; Check(WlanGetProfileList(h,ref id,Zero,out p));
        try {
            var names=new List<string>();
            for(int i=0;i<Marshal.ReadInt32(p);i++) names.Add(Name(p,8+i*516));
            return names;
        } finally { WlanFreeMemory(p); }
    }
    static string Current(IntPtr h, Guid id,out string ssid) {
        ssid=null;
        int size,type; IntPtr data;
        Check(WlanQueryInterface(h,ref id,7,Zero,out size,out data,out type)); // wlan_intf_opcode_current_connection
        try {
            if(size<520 || Marshal.ReadInt32(data)!=1)return null;
            if(size>=556){int length=Marshal.ReadInt32(data,520);if(length>0 && length<=32){byte[] bytes=new byte[length];Marshal.Copy(IntPtr.Add(data,524),bytes,0,length);try{ssid=new System.Text.UTF8Encoding(false,true).GetString(bytes);}catch(System.Text.DecoderFallbackException){ssid=null;}}}
            return Name(data,8);
        }
        finally { WlanFreeMemory(data); }
    }
    static string RadioProblem(IntPtr h, Guid id) {
        int size,type; IntPtr data;
        int rc=WlanQueryInterface(h,ref id,4,Zero,out size,out data,out type); // radio_state
        if(rc==50) return null; // Driver does not report radio state.
        Check(rc);
        try { return DecodeRadioState(data,size); } finally { WlanFreeMemory(data); }
    }
    internal static string DecodeRadioState(IntPtr data,int size) {
            if(data==Zero || size<4) return null;
            int count=Marshal.ReadInt32(data);
            if(count<=0 || count>64 || size<4+count*12) return null;
            bool hardware=true, software=true;
            for(int i=0;i<count;i++) {
                software &= Marshal.ReadInt32(data,8+i*12)==2;
                hardware &= Marshal.ReadInt32(data,12+i*12)==2;
            }
            return hardware ? CameraNetwork.Hardware : software ? "Wi-Fi is off. Turn it on in Windows to retry." : null;
    }
    internal static string Failure(int reason,string ssid) {
        if(reason==0x2800d) return "Wi-Fi password rejected."; // WLAN_REASON_CODE_KEY_MISMATCH
        if(reason==0x80002) return CameraNetwork.Missing; // WLAN_REASON_CODE_PROFILE_MISSING
        return "Could not join "+ssid+".";
    }
    // Cached WLAN_AVAILABLE_NETWORK list, keyed by exact profile within this interface.
    static Dictionary<string,string> Available(IntPtr h,Guid id) {
        IntPtr p; Check(WlanGetAvailableNetworkList(h,ref id,0,Zero,out p));
        try {
            var result=new Dictionary<string,string>(StringComparer.Ordinal);
            for(int i=0;i<Marshal.ReadInt32(p);i++) {
                var row=IntPtr.Add(p,8+i*628); string profile=Name(row,0);
                int length=Marshal.ReadInt32(row,512);
                if(profile.Length==0 || length<0 || length>32) continue;
                byte[] ssid=new byte[length]; Marshal.Copy(IntPtr.Add(row,516),ssid,0,length);
                bool connectable=Marshal.ReadInt32(row,556)!=0;
                bool failed=(Marshal.ReadInt32(row,620)&0x100)!=0;
                result[profile]=connectable && !failed ? null : Failure(connectable ? 0 : Marshal.ReadInt32(row,560),System.Text.Encoding.UTF8.GetString(ssid));
            }
            return result;
        } finally { WlanFreeMemory(p); }
    }
    public static CameraNetwork[] Read(CancellationToken stop) { return Read(stop,null); }
    internal static CameraNetwork[] Read(CancellationToken stop,Guid? connectedOnly) {
        IntPtr h,p; int version;
        Check(WlanOpenHandle(2,Zero,out version,out h));
        try {
            var interfaces=NetworkInterface.GetAllNetworkInterfaces(); int index;
            bool routed=GetBestInterface(BitConverter.ToUInt32(Camera.GetAddressBytes(),0),out index)==0;
            var rows=new List<CameraNetwork>(); Check(WlanEnumInterfaces(h,Zero,out p));
            try {
                for(int i=0;i<Marshal.ReadInt32(p);i++) {
                    stop.ThrowIfCancellationRequested();
                    var entry=IntPtr.Add(p,8+i*532);
                    var id=(Guid)Marshal.PtrToStructure(entry,typeof(Guid));
                    if(connectedOnly.HasValue && (id!=connectedOnly.Value || Marshal.ReadInt32(entry,528)!=1)) continue;
                    var nic=interfaces.FirstOrDefault(n=>String.Equals(n.Id,id.ToString("B"),StringComparison.OrdinalIgnoreCase));
                    var label=nic==null ? Name(entry,16) : nic.Name;
                    try {
                        var names=Profiles(h,id);
                        string ssid=null,active=Marshal.ReadInt32(entry,528)==1 ? Current(h,id,out ssid) : null;
                        bool route=routed && nic!=null && nic.Supports(NetworkInterfaceComponent.IPv4) && nic.GetIPProperties().GetIPv4Properties().Index==index;
                        IPAddress source=route ? RouteSource() : null;
                        if(route && !nic.GetIPProperties().UnicastAddresses.Any(a=>a.Address.Equals(source))) source=null;
                        string problem=active==null ? RadioProblem(h,id) : null;
                         var available=!connectedOnly.HasValue && active==null && problem==null ? Available(h,id) : null;
                         foreach(string name in names.DefaultIfEmpty()) {
                             string failure=null; bool visible=name!=null && available!=null && available.TryGetValue(name,out failure);
                             rows.Add(new CameraNetwork(id,label,name,active,route,problem,source,visible,failure,ssid));
                         }
                    } catch(UnauthorizedAccessException e) { rows.Add(new CameraNetwork(id,label,null,null,false,e.Message)); }
                    catch(Win32Exception e) { rows.Add(AdapterFailure(id,label,e)); }
                }
            } finally { WlanFreeMemory(p); }
            return rows.ToArray();
        } finally { WlanCloseHandle(h,Zero); }
    }
}
