// Windows desktop host. Only the OS-backed File from this app's top-level page
// can authorize a video. The host sends its path to the parent over a private pipe.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <ole2.h>
#include <wrl/client.h>
#include <string>
#include <memory>
#include <new>
#include <algorithm>
#include <cwchar>
#ifdef __MINGW32__
// Use the SDK's interface UUIDs directly with clang's MS extensions.
#undef __uuidof
#undef MIDL_INTERFACE
#define MIDL_INTERFACE(x) struct __declspec(uuid(x))
#endif
#include "WebView2.h"

using Microsoft::WRL::ComPtr;
using Text = std::unique_ptr<wchar_t, decltype(&CoTaskMemFree)>;
static HWND window;
static HANDLE parent;
static std::wstring home;
static ComPtr<ICoreWebView2Controller> controller;
static ComPtr<ICoreWebView2> view;
static bool ready = false;

template<class I, class A, class B> class Handler final : public I {
    using Fn = HRESULT (*)(A, B);
    LONG refs = 1;
    Fn fn;
public:
    explicit Handler(Fn f) : fn(f) {}
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (id != IID_IUnknown && id != __uuidof(I)) return E_NOINTERFACE;
        *out = static_cast<I*>(this);
        AddRef();
        return S_OK;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&refs); }
    ULONG STDMETHODCALLTYPE Release() override {
        ULONG left = InterlockedDecrement(&refs);
        if (!left) delete this;
        return left;
    }
    HRESULT STDMETHODCALLTYPE Invoke(A a, B b) override { return fn(a, b); }
};
template<class I, class A, class B> static ComPtr<I> callback(HRESULT (*fn)(A, B)) {
    ComPtr<I> result;
    result.Attach(new Handler<I, A, B>(fn));
    return result;
}

static bool emit(const std::wstring& line) {
    const int n = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, line.data(), (int)line.size(), nullptr, 0, nullptr, nullptr);
    if (n <= 0) return false;
    std::string buf(n, 0);
    if (!WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, line.data(), (int)line.size(), buf.data(), n, nullptr, nullptr)) return false;
    DWORD sent = 0;
    return WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), buf.data(), (DWORD)n, &sent, nullptr) && sent == (DWORD)n;
}

static bool trusted(const wchar_t* url) {
    return url && wcsncmp(url, home.c_str(), home.size()) == 0 &&
        (!url[home.size()] || url[home.size()] == L'#' || url[home.size()] == L'?');
}

static HRESULT message(ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) {
    LPWSTR raw = nullptr;
    if (FAILED(args->get_Source(&raw))) return S_OK;
    Text source(raw, CoTaskMemFree);
    if (!trusted(source.get()) || FAILED(args->TryGetWebMessageAsString(&raw))) return S_OK;
    Text ticket(raw, CoTaskMemFree);
    if (!ticket || wcslen(ticket.get()) != 32 || wcsspn(ticket.get(), L"0123456789abcdef") != 32) return S_OK;
    ComPtr<ICoreWebView2WebMessageReceivedEventArgs2> extended;
    ComPtr<ICoreWebView2ObjectCollectionView> objects;
    ComPtr<IUnknown> object;
    ComPtr<ICoreWebView2File> file;
    UINT32 count = 0;
    if (FAILED(args->QueryInterface(__uuidof(ICoreWebView2WebMessageReceivedEventArgs2), (void**)extended.GetAddressOf())) ||
        FAILED(extended->get_AdditionalObjects(&objects)) || !objects ||
        FAILED(objects->get_Count(&count)) || count != 1 ||
        FAILED(objects->GetValueAtIndex(0, &object)) || !object ||
        FAILED(object->QueryInterface(__uuidof(ICoreWebView2File), (void**)file.GetAddressOf())) ||
        FAILED(file->get_Path(&raw))) return S_OK;
    Text path(raw, CoTaskMemFree);
    if (path && *path && !wcspbrk(path.get(), L"\r\n"))
        emit(std::wstring(L"VIDEO ") + ticket.get() + L" " + path.get() + L"\n");
    return S_OK;
}

static void resize() {
    RECT bounds;
    if (controller && GetClientRect(window, &bounds)) controller->put_Bounds(bounds);
}
static LRESULT CALLBACK events(HWND hwnd, UINT msg, WPARAM w, LPARAM l) {
    switch (msg) {
        case WM_SIZE: resize(); return 0;
        case WM_MOVE: if (controller) controller->NotifyParentWindowPositionChanged(); break;
        case WM_SETFOCUS:
            if (controller) controller->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC);
            return 0;
        case WM_DPICHANGED: {
            auto r = reinterpret_cast<RECT*>(l);
            SetWindowPos(hwnd, nullptr, r->left, r->top, r->right-r->left, r->bottom-r->top, SWP_NOZORDER | SWP_NOACTIVATE);
            return 0;
        }
        case WM_TIMER:
            if (WaitForSingleObject(parent, 0) != WAIT_TIMEOUT) PostMessageW(hwnd, WM_CLOSE, 0, 0);
            return 0;
        case WM_DESTROY: PostQuitMessage(ready ? 0 : 1); return 0;
    }
    return DefWindowProcW(hwnd, msg, w, l);
}

static HRESULT navigate(ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) {
    LPWSTR raw = nullptr;
    if (FAILED(args->get_Uri(&raw))) return args->put_Cancel(TRUE);
    Text uri(raw, CoTaskMemFree);
    if (!trusted(uri.get())) args->put_Cancel(TRUE);
    return S_OK;
}
static HRESULT completed(ICoreWebView2*, ICoreWebView2NavigationCompletedEventArgs* args) {
    if (ready) return S_OK;
    BOOL ok = FALSE;
    if (FAILED(args->get_IsSuccess(&ok)) || !ok || !emit(L"READY\n")) {
        PostQuitMessage(1);
        return S_OK;
    }
    ready = true;
    ShowWindow(window, SW_SHOW);
    SetForegroundWindow(window);
    return S_OK;
}
static HRESULT closeRequested(ICoreWebView2*, IUnknown*) {
    PostMessageW(window, WM_CLOSE, 0, 0);
    return S_OK;
}
static HRESULT created(HRESULT status, ICoreWebView2Controller* value) {
    EventRegistrationToken token{};
    controller = value;
    if (FAILED(status) || !controller || FAILED(controller->get_CoreWebView2(&view)) || !view ||
        FAILED(view->add_NavigationStarting(callback<ICoreWebView2NavigationStartingEventHandler>(navigate).Get(), &token)) ||
        FAILED(view->add_NavigationCompleted(callback<ICoreWebView2NavigationCompletedEventHandler>(completed).Get(), &token)) ||
        FAILED(view->add_WebMessageReceived(callback<ICoreWebView2WebMessageReceivedEventHandler>(message).Get(), &token)) ||
        FAILED(view->add_WindowCloseRequested(callback<ICoreWebView2WindowCloseRequestedEventHandler>(closeRequested).Get(), &token))) {
        PostQuitMessage(1);
        return S_OK;
    }
    resize();
    controller->put_IsVisible(TRUE);
    if (FAILED(view->Navigate(home.c_str()))) PostQuitMessage(1);
    return S_OK;
}
static HRESULT environment(HRESULT status, ICoreWebView2Environment* env) {
    if (FAILED(status) || !env || FAILED(env->CreateCoreWebView2Controller(window,
            callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(created).Get())))
        PostQuitMessage(1);
    return S_OK;
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
    int argc = 0;
    auto argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (!argv || argc != 4) return 1;
    const int port = _wtoi(argv[1]);
    if (port < 1 || port > 65535) return 1;
    home = L"http://127.0.0.1:" + std::to_wstring(port) + L"/";
    std::wstring profile(argv[2]);
    parent = OpenProcess(SYNCHRONIZE, FALSE, wcstoul(argv[3], nullptr, 10));
    LocalFree(argv);
    if (!parent) return 1;

    wchar_t exe[32768];
    DWORD len = GetModuleFileNameW(nullptr, exe, ARRAYSIZE(exe));
    if (!len || len >= ARRAYSIZE(exe)) return 1;
    std::wstring dll(exe);
    dll.replace(dll.find_last_of(L'\\') + 1, std::wstring::npos, L"WebView2Loader.dll");
    HMODULE loader = LoadLibraryExW(dll.c_str(), nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!loader) return 1;
    auto create = reinterpret_cast<decltype(&CreateCoreWebView2EnvironmentWithOptions)>(
        GetProcAddress(loader, "CreateCoreWebView2EnvironmentWithOptions"));
    if (!create || FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED))) return 1;
    // Older Windows releases may not provide per-monitor v2.
    auto dpi = reinterpret_cast<BOOL (WINAPI *)(DPI_AWARENESS_CONTEXT)>(
        GetProcAddress(GetModuleHandleW(L"user32.dll"), "SetProcessDpiAwarenessContext"));
    if (dpi) dpi(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    WNDCLASSW cls{};
    cls.lpfnWndProc = events;
    cls.hInstance = instance;
    cls.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(1));
    cls.hCursor = LoadCursorW(nullptr, MAKEINTRESOURCEW(32512));
    cls.lpszClassName = L"ClawChatDesktop";
    if (!RegisterClassW(&cls)) return 1;
    HDC screen = GetDC(nullptr);
    const int scale = screen ? GetDeviceCaps(screen, LOGPIXELSX) : 96;
    if (screen) ReleaseDC(nullptr, screen);
    window = CreateWindowExW(0, cls.lpszClassName, L"ClawChat", WS_OVERLAPPEDWINDOW,
        CW_USEDEFAULT, CW_USEDEFAULT, std::min(MulDiv(1180, scale, 96), GetSystemMetrics(SM_CXSCREEN)),
        std::min(MulDiv(780, scale, 96), GetSystemMetrics(SM_CYSCREEN)), nullptr, nullptr, instance, nullptr);
    if (!window || !SetTimer(window, 1, 1000, nullptr) ||
        FAILED(create(nullptr, profile.c_str(), nullptr,
            callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(environment).Get()))) return 1;
    MSG msg{};
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    if (controller) controller->Close();
    view.Reset();
    controller.Reset();
    CloseHandle(parent);
    CoUninitialize();
    return static_cast<int>(msg.wParam);
}
