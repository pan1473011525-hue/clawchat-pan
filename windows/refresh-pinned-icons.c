#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shlobj.h>
#include <shellapi.h>
#include <strsafe.h>
#include <wchar.h>

// 更新现有固定项的图标，保留目标、参数、AppUserModelID 和用户的排列。
static BOOL browser_pin(IShellLinkW *link, const wchar_t *target, const wchar_t *profile, const wchar_t *url)
{
    const wchar_t *name = wcsrchr(target, L'\\');
    if (!name || (_wcsicmp(name + 1, L"msedge.exe") && _wcsicmp(name + 1, L"chrome.exe"))) return FALSE;
    // CommandLineToArgvW 对第一个词使用程序名规则，补上这个位置再解析带空格的参数。
    wchar_t args[8192] = L"app ";
    if (FAILED(IShellLinkW_GetArguments(link, args + 4, ARRAYSIZE(args) - 4)) || !args[4]) return FALSE;
    int count;
    wchar_t **argv = CommandLineToArgvW(args, &count);
    if (!argv) return FALSE;
    BOOL own_profile = FALSE, own_url = FALSE;
    for (int i = 1; i < count; i++) {
        if (!_wcsnicmp(argv[i], L"--user-data-dir=", 16))
            own_profile = !_wcsicmp(argv[i] + 16, profile);
        if (!_wcsnicmp(argv[i], L"--app=", 6)) {
            wchar_t *value = argv[i] + 6;
            size_t len = wcslen(value);
            if (len && value[len - 1] == L'/') value[len - 1] = 0;
            own_url = !_wcsicmp(value, url);
        }
    }
    LocalFree(argv);
    return own_profile && own_url;
}

static void refresh_link(const wchar_t *file, const wchar_t *launcher, const wchar_t *icon,
                         const wchar_t *profile, const wchar_t *url)
{
    IShellLinkW *link = NULL;
    IPersistFile *persist = NULL;
    wchar_t target[MAX_PATH], previous[MAX_PATH];
    int index;
    if (FAILED(CoCreateInstance(&CLSID_ShellLink, NULL, CLSCTX_INPROC_SERVER, &IID_IShellLinkW, (void **)&link))) return;
    if (FAILED(IShellLinkW_QueryInterface(link, &IID_IPersistFile, (void **)&persist)) ||
        FAILED(IPersistFile_Load(persist, file, STGM_READ)) ||
        FAILED(IShellLinkW_GetPath(link, target, ARRAYSIZE(target), NULL, SLGP_RAWPATH))) goto done;
    if (_wcsicmp(target, launcher) && !browser_pin(link, target, profile, url)) goto done;
    if (SUCCEEDED(IShellLinkW_GetIconLocation(link, previous, ARRAYSIZE(previous), &index)) &&
        index == 0 && !_wcsicmp(previous, icon)) goto done;
    if (SUCCEEDED(IShellLinkW_SetIconLocation(link, icon, 0)) && SUCCEEDED(IPersistFile_Save(persist, file, TRUE)))
        SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW, file, NULL);
done:
    if (persist) IPersistFile_Release(persist);
    IShellLinkW_Release(link);
}

static void scan_pins(const wchar_t *dir, BOOL subfolders, const wchar_t *launcher, const wchar_t *icon,
                      const wchar_t *profile, const wchar_t *url)
{
    wchar_t search[MAX_PATH], file[MAX_PATH];
    DWORD dir_attrs = GetFileAttributesW(dir);
    if (dir_attrs == INVALID_FILE_ATTRIBUTES || (dir_attrs & FILE_ATTRIBUTE_REPARSE_POINT)) return;
    if (FAILED(StringCchPrintfW(search, ARRAYSIZE(search), L"%ls\\%ls", dir, subfolders ? L"*" : L"*.lnk"))) return;
    WIN32_FIND_DATAW item;
    HANDLE items = FindFirstFileW(search, &item);
    if (items == INVALID_HANDLE_VALUE) return;
    do {
        if (item.cFileName[0] == L'.' || (item.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) ||
            FAILED(StringCchPrintfW(file, ARRAYSIZE(file), L"%ls\\%ls", dir, item.cFileName))) continue;
        if (subfolders && (item.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY))
            scan_pins(file, FALSE, launcher, icon, profile, url);
        else if (!subfolders && !(item.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY))
            refresh_link(file, launcher, icon, profile, url);
    } while (FindNextFileW(items, &item));
    FindClose(items);
}

int wmain(int argc, wchar_t **argv)
{
    if (argc != 3) return 1;
    wchar_t roaming[MAX_PATH], data[MAX_PATH], profile[MAX_PATH], port[8], url[48], dir[MAX_PATH];
    if (FAILED(SHGetFolderPathW(NULL, CSIDL_APPDATA, NULL, 0, roaming))) return 1;
    DWORD length = GetEnvironmentVariableW(L"CLAWCHAT_HOME", data, ARRAYSIZE(data));
    if (length >= ARRAYSIZE(data)) return 1;
    if (!length && (FAILED(SHGetFolderPathW(NULL, CSIDL_PROFILE, NULL, 0, data)) ||
                    FAILED(StringCchCatW(data, ARRAYSIZE(data), L"\\.clawchat")))) return 1;
    if (FAILED(StringCchPrintfW(profile, ARRAYSIZE(profile), L"%ls\\window", data))) return 1;
    length = GetEnvironmentVariableW(L"CLAWCHAT_PORT", port, ARRAYSIZE(port));
    if (length >= ARRAYSIZE(port) || FAILED(StringCchPrintfW(url, ARRAYSIZE(url), L"http://127.0.0.1:%ls", length ? port : L"7317"))) return 1;
    if (FAILED(CoInitializeEx(NULL, COINIT_APARTMENTTHREADED))) return 1;
    const wchar_t *quick_launch = L"Microsoft\\Internet Explorer\\Quick Launch";
    PWSTR pinned = NULL, implicit = NULL;
    if (SUCCEEDED(SHGetKnownFolderPath(&FOLDERID_UserPinned, KF_FLAG_DONT_VERIFY, NULL, &pinned)) &&
        SUCCEEDED(StringCchPrintfW(dir, ARRAYSIZE(dir), L"%ls\\TaskBar", pinned)))
        scan_pins(dir, FALSE, argv[1], argv[2], profile, url);
    if (SUCCEEDED(SHGetKnownFolderPath(&FOLDERID_ImplicitAppShortcuts, KF_FLAG_DONT_VERIFY, NULL, &implicit)))
        scan_pins(implicit, TRUE, argv[1], argv[2], profile, url);
    // Chromium 历史版本也使用 Quick Launch 下的同名目录。
    if (SUCCEEDED(StringCchPrintfW(dir, ARRAYSIZE(dir), L"%ls\\%ls\\ImplicitAppShortcuts", roaming, quick_launch)))
        scan_pins(dir, TRUE, argv[1], argv[2], profile, url);
    CoTaskMemFree(implicit);
    CoTaskMemFree(pinned);
    CoUninitialize();
    return 0;
}
