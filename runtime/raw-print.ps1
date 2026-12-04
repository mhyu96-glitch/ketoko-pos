param(
  [Parameter(Mandatory=$true)][string]$FilePath,
  [string]$PrinterName = ""
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing
if ([string]::IsNullOrWhiteSpace($PrinterName)) {
  $ps = New-Object System.Drawing.Printing.PrinterSettings
  $PrinterName = $ps.PrinterName
}
if ([string]::IsNullOrWhiteSpace($PrinterName)) {
  Write-Error "Tidak ada Default Printer aktif di Windows."
  exit 2
}

$code = @"
using System;
using System.IO;
using System.Runtime.InteropServices;

public class KetokoRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFOA {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }

  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);

  [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true)]
  public static extern bool ClosePrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);

  [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);

  [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true)]
  public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);

  public static string SendBytes(string printerName, byte[] bytes) {
    IntPtr hPrinter;
    if (!OpenPrinter(printerName.Normalize(), out hPrinter, IntPtr.Zero)) {
      return "OpenPrinter gagal (" + Marshal.GetLastWin32Error() + ") untuk " + printerName;
    }
    try {
      DOCINFOA di = new DOCINFOA();
      di.pDocName = "Ketoko POS Struk RAW";
      di.pDataType = "RAW";
      if (!StartDocPrinter(hPrinter, 1, di)) {
        return "StartDocPrinter gagal (" + Marshal.GetLastWin32Error() + ")";
      }
      try {
        if (!StartPagePrinter(hPrinter)) {
          return "StartPagePrinter gagal (" + Marshal.GetLastWin32Error() + ")";
        }
        try {
          IntPtr pUnmanaged = Marshal.AllocCoTaskMem(bytes.Length);
          try {
            Marshal.Copy(bytes, 0, pUnmanaged, bytes.Length);
            int written = 0;
            if (!WritePrinter(hPrinter, pUnmanaged, bytes.Length, out written)) {
              return "WritePrinter gagal (" + Marshal.GetLastWin32Error() + ")";
            }
          } finally {
            Marshal.FreeCoTaskMem(pUnmanaged);
          }
        } finally {
          EndPagePrinter(hPrinter);
        }
      } finally {
        EndDocPrinter(hPrinter);
      }
      return "OK:" + printerName;
    } finally {
      ClosePrinter(hPrinter);
    }
  }
}
"@

Add-Type -TypeDefinition $code -Language CSharp
$bytes = [System.IO.File]::ReadAllBytes($FilePath)
$res = [KetokoRawPrinter]::SendBytes($PrinterName, $bytes)
if ($res.StartsWith("OK:")) {
  Write-Output $res
  exit 0
} else {
  Write-Error $res
  exit 3
}
