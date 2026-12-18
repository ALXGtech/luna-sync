#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shobjidl.h>
#include <string>

static bool FileExistsW(const std::wstring& path) {
  DWORD attr = GetFileAttributesW(path.c_str());
  return attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY) == 0;
}

static void ClearInheritedVars() {
  static const wchar_t* kVars[] = {
    L"NODE_OPTIONS",
    L"NODE_PATH",
    L"LUNA_PERSONAL_CHECK",
    L"LUNA_PHYSICAL_SCENARIO",
    L"LUNA_E2E_USER_DATA_DIR",
    L"LUNA_PERSONAL_HOME",
    L"ELECTRON_RUN_AS_NODE",
    L"VITE_DEV_SERVER_URL",
  };
  for (const wchar_t* name : kVars) {
    SetEnvironmentVariableW(name, nullptr);
  }
}

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
  SetCurrentProcessExplicitAppUserModelID(L"com.alxgtech.lunasync");

  std::wstring exePath(32768, L'\0');
  DWORD len = GetModuleFileNameW(nullptr, &exePath[0], static_cast<DWORD>(exePath.size()));
  if (len == 0 || len >= exePath.size()) {
    MessageBoxW(nullptr, L"Could not resolve LunaSync.exe location.", L"Luna Sync", MB_OK | MB_ICONERROR);
    return 1;
  }
  exePath.resize(len);

  size_t slash = exePath.find_last_of(L"\\/");
  if (slash == std::wstring::npos) {
    MessageBoxW(nullptr, L"Unexpected launcher path.", L"Luna Sync", MB_OK | MB_ICONERROR);
    return 1;
  }
  std::wstring baseDir = exePath.substr(0, slash);
  std::wstring nodeExe = baseDir + L"\\runtime\\node.exe";
  std::wstring scriptPath = baseDir + L"\\apps\\luna-personal\\scripts\\personal-launch.mjs";

  if (!FileExistsW(nodeExe) || !FileExistsW(scriptPath)) {
    std::wstring msg = L"Luna Sync runtime files were not found next to LunaSync.exe.\n\nExpected:\n" + nodeExe + L"\n" + scriptPath;
    MessageBoxW(nullptr, msg.c_str(), L"Luna Sync", MB_OK | MB_ICONERROR);
    return 1;
  }

  ClearInheritedVars();

  std::wstring cmdLine = L"\"" + nodeExe + L"\" \"" + scriptPath + L"\"";
  STARTUPINFOW si{};
  si.cb = sizeof(si);
  si.dwFlags = STARTF_USESHOWWINDOW;
  si.wShowWindow = SW_HIDE;

  PROCESS_INFORMATION pi{};
  BOOL ok = CreateProcessW(
    nodeExe.c_str(),
    &cmdLine[0],
    nullptr,
    nullptr,
    FALSE,
    CREATE_NO_WINDOW,
    nullptr,
    baseDir.c_str(),
    &si,
    &pi
  );

  if (!ok) {
    DWORD err = GetLastError();
    std::wstring msg = L"Failed to start Luna Sync (Win32 error " + std::to_wstring(err) + L").";
    MessageBoxW(nullptr, msg.c_str(), L"Luna Sync", MB_OK | MB_ICONERROR);
    return 1;
  }

  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  return 0;
}
