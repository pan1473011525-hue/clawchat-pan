#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wchar.h>

static int report_error(const wchar_t *zh, const wchar_t *en)
{
    BOOL chinese = PRIMARYLANGID(GetUserDefaultUILanguage()) == LANG_CHINESE;
    MessageBoxW(NULL, chinese ? zh : en, L"ClawChat", MB_OK | MB_ICONERROR);
    return 1;
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR command_line, int show)
{
    (void)instance;
    (void)previous;
    (void)command_line;
    (void)show;

    const wchar_t *repair_zh = L"ClawChat 无法启动。请重新运行 Windows 安装程序。";
    const wchar_t *repair_en = L"ClawChat couldn’t start. Run the Windows installer again.";
    wchar_t root[MAX_PATH];
    wchar_t node[MAX_PATH];
    wchar_t arguments[2 * MAX_PATH + 8];

    DWORD length = GetModuleFileNameW(NULL, root, ARRAYSIZE(root));
    if (!length || length >= ARRAYSIZE(root)) return report_error(repair_zh, repair_en);
    wchar_t *separator = wcsrchr(root, L'\\');
    if (!separator) return report_error(repair_zh, repair_en);
    *separator = L'\0';

    if (swprintf(node, ARRAYSIZE(node), L"%ls\\runtime\\node.exe", root) < 0 ||
        swprintf(arguments, ARRAYSIZE(arguments), L"\"%ls\" \"%ls\\windows\\launch.js\"", node, root) < 0) {
        return report_error(repair_zh, repair_en);
    }

    // 创建 Node 进程时与安装程序共用互斥锁，避免覆盖到刚开始启动的文件。
    HANDLE gate = CreateMutexW(NULL, FALSE, L"Local\\ClawChatPan.Setup");
    if (!gate) return report_error(repair_zh, repair_en);
    DWORD waited = WaitForSingleObject(gate, 1500);
    if (waited != WAIT_OBJECT_0 && waited != WAIT_ABANDONED) {
        CloseHandle(gate);
        return report_error(L"ClawChat 正在安装或卸载。请等操作完成后再打开。",
                            L"ClawChat is being installed or removed. Open it once Setup has finished.");
    }

    STARTUPINFOW startup = { .cb = sizeof(startup) };
    PROCESS_INFORMATION process;
    BOOL started = CreateProcessW(node, arguments, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, root, &startup, &process);
    ReleaseMutex(gate);
    CloseHandle(gate);

    if (!started) return report_error(repair_zh, repair_en);
    CloseHandle(process.hThread);
    CloseHandle(process.hProcess);
    return 0;
}
