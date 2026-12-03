// 为未打包的桌面应用注册 AUMID 快捷方式。
//
// Windows 只认「有开始菜单快捷方式」的 AUMID：没有快捷方式时，进程创建的 SMTC
// 会话不会进系统会话列表（GetSessions() 读不到，媒体面板也不显示），而且
// SetCurrentProcessExplicitAppUserModelID / DisplayUpdater.Update() 全都不报错，
// 排查起来非常隐蔽。所以每次启动都把快捷方式补一遍（幂等）。

using System.Runtime.InteropServices;
using System.Text;

namespace MusicBridgeSmtc;

internal static class Shortcut
{
    internal const string AppId = "com.xingyue.zhiyin";
    internal const string DisplayName = "星月知音";

    private static readonly Guid PkeyAppUserModelIdFmtid = new("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    private const uint PkeyAppUserModelIdPid = 5;

    public static string LinkPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
        @"Microsoft\Windows\Start Menu\Programs", DisplayName + ".lnk");

    /// <summary>确保开始菜单里有带 AUMID 的快捷方式，返回是否可用。</summary>
    public static bool Ensure(string exePath, string arguments, string iconPath, Action<string> log = null)
    {
        try
        {
            // 路径偶尔会以正斜杠形式传进来（bash / 某些启动器），快捷方式里统一成
            // 反斜杠：任务栏和开始菜单按这个路径取图标，混用分隔符时容易取不到。
            exePath = (exePath ?? "").Replace('/', '\\');
            iconPath = (iconPath ?? "").Replace('/', '\\');

            var link = (IShellLinkW)new ShellLinkCoClass();
            link.SetPath(exePath);
            link.SetArguments(arguments);
            link.SetWorkingDirectory(Path.GetDirectoryName(exePath) ?? "");
            link.SetDescription(DisplayName);
            if (!string.IsNullOrEmpty(iconPath)) link.SetIconLocation(iconPath, 0);

            var store = (IPropertyStore)link;
            var key = new PROPERTYKEY { fmtid = PkeyAppUserModelIdFmtid, pid = PkeyAppUserModelIdPid };
            // VT_LPWSTR = 31，字符串内存由 COM 任务分配器持有，进程退出前一直有效
            var pv = new PROPVARIANT { vt = 31, p = Marshal.StringToCoTaskMemUni(AppId) };
            store.SetValue(ref key, ref pv);
            store.Commit();

            var path = LinkPath;
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            ((IPersistFile)link).Save(path, true);
            return true;
        }
        catch (Exception ex)
        {
            log?.Invoke("shortcut exception " + ex.GetType().Name + ": " + ex.Message);
            return false;
        }
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct PROPVARIANT
    {
        public ushort vt;
        public ushort r1, r2, r3;
        public IntPtr p;
        public IntPtr p2;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    private struct PROPERTYKEY
    {
        public Guid fmtid;
        public uint pid;
    }

    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    private class ShellLinkCoClass { }

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellLinkW
    {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszFile, int cch, IntPtr pfd, uint fFlags);
        void GetIDList(out IntPtr ppidl);
        void SetIDList(IntPtr pidl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszName, int cch);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszDir, int cch);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszArgs, int cch);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
        void GetHotkey(out short pwHotkey);
        void SetHotkey(short wHotkey);
        void GetShowCmd(out int piShowCmd);
        void SetShowCmd(int iShowCmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder pszIconPath, int cch, out int piIcon);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);
        void Resolve(IntPtr hwnd, uint fFlags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
    }

    [ComImport, Guid("0000010b-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPersistFile
    {
        void GetClassID(out Guid pClassID);
        [PreserveSig] int IsDirty();
        void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
        void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, [MarshalAs(UnmanagedType.Bool)] bool fRemember);
        void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
        void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        void GetCount(out uint cProps);
        void GetAt(uint iProp, out PROPERTYKEY pkey);
        void GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        void SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
        void Commit();
    }
}
