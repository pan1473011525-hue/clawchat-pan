#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wchar.h>

static BOOL remove_tree(const wchar_t *file)
{
    DWORD attributes = GetFileAttributesW(file);
    if (attributes == INVALID_FILE_ATTRIBUTES) {
        DWORD error = GetLastError();
        return error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND;
    }
    if (!(attributes & FILE_ATTRIBUTE_DIRECTORY)) return DeleteFileW(file);
    // 目录联接和符号链接只删链接本身，绝不进入它指向的目录。
    if (attributes & FILE_ATTRIBUTE_REPARSE_POINT) return RemoveDirectoryW(file);

    wchar_t entry[MAX_PATH];
    if (swprintf(entry, ARRAYSIZE(entry), L"%ls\\*", file) < 0) return FALSE;
    WIN32_FIND_DATAW info;
    HANDLE search = FindFirstFileW(entry, &info);
    if (search == INVALID_HANDLE_VALUE) {
        return GetLastError() == ERROR_FILE_NOT_FOUND && RemoveDirectoryW(file);
    }
    BOOL ok = TRUE;
    do {
        if (!wcscmp(info.cFileName, L".") || !wcscmp(info.cFileName, L"..")) continue;
        if (swprintf(entry, ARRAYSIZE(entry), L"%ls\\%ls", file, info.cFileName) < 0 || !remove_tree(entry)) {
            ok = FALSE;
            break;
        }
    } while (FindNextFileW(search, &info));
    if (ok && GetLastError() != ERROR_NO_MORE_FILES) ok = FALSE;
    FindClose(search);
    return ok && RemoveDirectoryW(file);
}

int wmain(int argc, wchar_t **argv)
{
    return argc == 2 && remove_tree(argv[1]) ? 0 : 1;
}
