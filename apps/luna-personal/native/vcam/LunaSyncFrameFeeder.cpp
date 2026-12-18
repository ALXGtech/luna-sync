// LunaSyncFrameFeeder.exe
// Reads raw NV12 frames from binary stdin and publishes them into the
// Win32 named shared-memory ring "LunaSyncFrames" (LBR1 format).

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <sddl.h>
#include <io.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <vector>
#include <string>

#include "FrameRingLayout.h"

#pragma comment(lib, "advapi32.lib")

static bool ReadExact(HANDLE hIn, unsigned char* dst, size_t count) {
    size_t got = 0;
    while (got < count) {
        DWORD chunk = (DWORD)((count - got) > (1024u * 1024u) ? (1024u * 1024u) : (count - got));
        DWORD nRead = 0;
        BOOL ok = ReadFile(hIn, dst + got, chunk, &nRead, NULL);
        if (!ok || nRead == 0) {
            return false;
        }
        got += (size_t)nRead;
    }
    return true;
}

static HANDLE CreatePermissiveMapping(const wchar_t* name, size_t totalBytes) {
    PSECURITY_DESCRIPTOR sd = NULL;
    SECURITY_ATTRIBUTES sa;
    ZeroMemory(&sa, sizeof(sa));
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = FALSE;

    // Allow any local process in this user session to read the frame ring.
    if (ConvertStringSecurityDescriptorToSecurityDescriptorW(
            L"D:(A;;GA;;;WD)", SDDL_REVISION_1, &sd, NULL)) {
        sa.lpSecurityDescriptor = sd;
    }

    DWORD sizeHigh = (DWORD)((uint64_t)totalBytes >> 32);
    DWORD sizeLow = (DWORD)((uint64_t)totalBytes & 0xFFFFFFFFu);
    HANDLE hMap = CreateFileMappingW(
        INVALID_HANDLE_VALUE,
        sd ? &sa : NULL,
        PAGE_READWRITE,
        sizeHigh,
        sizeLow,
        name);

    if (sd) {
        LocalFree(sd);
    }
    return hMap;
}

int wmain(int argc, wchar_t** argv) {
    int width = 1280;
    int height = 720;
    std::wstring ringName = kLunaSyncRingName;

    for (int i = 1; i < argc; ++i) {
        if (wcscmp(argv[i], L"--width") == 0 && i + 1 < argc) {
            width = _wtoi(argv[++i]);
        } else if (wcscmp(argv[i], L"--height") == 0 && i + 1 < argc) {
            height = _wtoi(argv[++i]);
        } else if (wcscmp(argv[i], L"--name") == 0 && i + 1 < argc) {
            ringName = argv[++i];
        }
    }

    if (width <= 0 || height <= 0 || (width & 1) != 0 || (height & 1) != 0 ||
        width > kLunaSyncMaxWidth || height > kLunaSyncMaxHeight) {
        fwprintf(stderr, L"[LunaSyncFrameFeeder] Invalid geometry %dx%d\n", width, height);
        return 2;
    }

    const int stride = width;
    const int frameBytes = stride * height * 3 / 2;

    HANDLE hMap = CreatePermissiveMapping(ringName.c_str(), kLunaSyncMappingBytes);
    if (!hMap) {
        fwprintf(stderr, L"[LunaSyncFrameFeeder] CreateFileMappingW failed: %lu\n", GetLastError());
        return 3;
    }

    unsigned char* base = (unsigned char*)MapViewOfFile(hMap, FILE_MAP_ALL_ACCESS, 0, 0, kLunaSyncMappingBytes);
    if (!base) {
        fwprintf(stderr, L"[LunaSyncFrameFeeder] MapViewOfFile failed: %lu\n", GetLastError());
        CloseHandle(hMap);
        return 4;
    }

    LunaSyncRingHeader* hdr = (LunaSyncRingHeader*)base;
    int64_t seq = 0;
    if (hdr->magic == kLunaSyncRingMagic && hdr->writeSeq > 0) {
        seq = hdr->writeSeq;
    } else {
        ZeroMemory(base, kLunaSyncRingHeaderBytes);
    }

    // Ensure reader waits until first frame of this geometry is written if fresh,
    // or seamlessly transitions if already running.
    hdr->version = kLunaSyncRingVersion;
    hdr->width = width;
    hdr->height = height;
    hdr->stride = stride;
    hdr->frameBytes = frameBytes;
    hdr->slots = kLunaSyncRingSlots;
    hdr->reserved = 0;
    MemoryBarrier();
    hdr->magic = kLunaSyncRingMagic;
    MemoryBarrier();

    _setmode(_fileno(stdin), _O_BINARY);
    HANDLE hIn = GetStdHandle(STD_INPUT_HANDLE);
    std::vector<unsigned char> buf((size_t)frameBytes);

    int64_t published = 0;
    while (ReadExact(hIn, buf.data(), (size_t)frameBytes)) {
        int slot = (int)(seq % kLunaSyncRingSlots);
        unsigned char* dst = base + kLunaSyncRingHeaderBytes + (size_t)slot * (size_t)frameBytes;
        memcpy(dst, buf.data(), (size_t)frameBytes);

        // Re-assert geometry before publishing writeSeq so readers always see matching header+slot.
        hdr->width = width;
        hdr->height = height;
        hdr->stride = stride;
        hdr->frameBytes = frameBytes;
        hdr->slots = kLunaSyncRingSlots;
        hdr->timestampMs = (int64_t)GetTickCount64();
        hdr->frameIndex = seq;
        MemoryBarrier();
        InterlockedExchange64((volatile LONG64*)&hdr->writeSeq, seq + 1);
        seq += 1;
        published += 1;
    }

    // Mark timestamp stale on clean shutdown so DirectShow clients drop to standby quickly.
    hdr->timestampMs = 0;
    MemoryBarrier();

    UnmapViewOfFile(base);
    CloseHandle(hMap);
    return 0;
}
