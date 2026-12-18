// LunaSyncVirtualCam.cpp
// Standalone x64 Windows DirectShow COM video capture source filter ("LunaSync Virtual Camera").
// Zero dependency on external DirectShow baseclasses.
// Reads NV12 frames from Win32 shared-memory ring "LunaSyncFrames" (LBR1 layout, Apache-2.0
// contract from LunaBridge/FrameRing.cs) and outputs NV12, YUY2, or RGB32 at 1280x720@30 and 1920x1080@30.

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <objbase.h>
#include <olectl.h>
#include <initguid.h>
#include <dshow.h>
#include <dvdmedia.h>
#include <mmsystem.h>
#include <stdint.h>
#include <string.h>
#include <stdlib.h>
#include <math.h>
#include <vector>

#include "FrameRingLayout.h"

#pragma comment(lib, "strmiids.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "oleaut32.lib")
#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "winmm.lib")
#pragma comment(lib, "uuid.lib")

// {8D2C6B21-A04F-4B22-AE7C-3B2233445566}
DEFINE_GUID(CLSID_LunaSyncVirtualCam,
    0x8d2c6b21, 0xa04f, 0x4b22, 0xae, 0x7c, 0x3b, 0x22, 0x33, 0x44, 0x55, 0x66);

// Define MEDIASUBTYPE_NV12 locally if not already linked.
static const GUID kSubtypeNV12 =
    { 0x3231564E, 0x0000, 0x0010, { 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71 } };
static const GUID kSubtypeYUY2 =
    { 0x32595559, 0x0000, 0x0010, { 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71 } };
static const GUID kSubtypeRGB32 =
    { 0xE436EB7E, 0x524F, 0x11CE, { 0x9F, 0x53, 0x00, 0x20, 0xAF, 0x0B, 0xA7, 0x70 } };

static const wchar_t* const kFilterFriendlyName = L"LunaSync Virtual Camera";
static const wchar_t* const kFilterClsidStr = L"{8D2C6B21-A04F-4B22-AE7C-3B2233445566}";
static const wchar_t* const kVideoInputCatStr = L"{860BB310-5D01-11d0-BD3B-00A0C911CE86}";
static const wchar_t* const kPinName = L"Capture";
static const int64_t kStaleTimeoutMs = 2500;
static const REFERENCE_TIME kDefaultFrameTime = 333333LL; // 30 fps in 100ns units

static HMODULE g_hModule = NULL;
static volatile LONG g_dllRefCount = 0;

// ---------------------------------------------------------------------------
// Supported pixel formats & capability table
// ---------------------------------------------------------------------------
enum PixelFmt {
    FMT_NV12 = 0,
    FMT_YUY2 = 1,
    FMT_RGB32 = 2
};

struct CapSpec {
    int width;
    int height;
    PixelFmt fmt;
    int fps;
};

static const CapSpec kCaps[] = {
    { 1280, 720,  FMT_NV12,  30 },
    { 1280, 720,  FMT_YUY2,  30 },
    { 1280, 720,  FMT_RGB32, 30 },
    { 1920, 1080, FMT_NV12,  30 },
    { 1920, 1080, FMT_YUY2,  30 },
    { 1920, 1080, FMT_RGB32, 30 },
};
static const int kCapsCount = (int)(sizeof(kCaps) / sizeof(kCaps[0]));

struct ParsedFormat {
    int width;
    int height;
    PixelFmt fmt;
    bool bottomUp;
    REFERENCE_TIME avgTimePerFrame;
    DWORD sampleBytes;
};

static DWORD SampleBytesFor(int w, int h, PixelFmt fmt) {
    if (fmt == FMT_NV12) return (DWORD)((size_t)w * (size_t)h * 3u / 2u);
    if (fmt == FMT_YUY2) return (DWORD)((size_t)w * (size_t)h * 2u);
    return (DWORD)((size_t)w * (size_t)h * 4u);
}

static void FreeMediaTypeContents(AM_MEDIA_TYPE& mt) {
    if (mt.cbFormat != 0 && mt.pbFormat != NULL) {
        CoTaskMemFree(mt.pbFormat);
        mt.cbFormat = 0;
        mt.pbFormat = NULL;
    }
    if (mt.pUnk != NULL) {
        mt.pUnk->Release();
        mt.pUnk = NULL;
    }
}

static HRESULT CopyMediaTypeDeep(AM_MEDIA_TYPE* dst, const AM_MEDIA_TYPE* src) {
    if (!dst || !src) return E_POINTER;
    *dst = *src;
    dst->pbFormat = NULL;
    dst->cbFormat = 0;
    dst->pUnk = NULL;
    if (src->cbFormat > 0 && src->pbFormat != NULL) {
        dst->pbFormat = (BYTE*)CoTaskMemAlloc(src->cbFormat);
        if (!dst->pbFormat) return E_OUTOFMEMORY;
        memcpy(dst->pbFormat, src->pbFormat, src->cbFormat);
        dst->cbFormat = src->cbFormat;
    }
    if (src->pUnk != NULL) {
        dst->pUnk = src->pUnk;
        dst->pUnk->AddRef();
    }
    return S_OK;
}

static HRESULT BuildMediaTypeForSpec(const CapSpec& spec, bool bottomUpRgb, REFERENCE_TIME avgTime, AM_MEDIA_TYPE* outMt) {
    if (!outMt) return E_POINTER;
    ZeroMemory(outMt, sizeof(*outMt));
    VIDEOINFOHEADER* vih = (VIDEOINFOHEADER*)CoTaskMemAlloc(sizeof(VIDEOINFOHEADER));
    if (!vih) return E_OUTOFMEMORY;
    ZeroMemory(vih, sizeof(VIDEOINFOHEADER));

    REFERENCE_TIME frameTime = avgTime > 0 ? avgTime : (10000000LL / spec.fps);
    DWORD imgSize = SampleBytesFor(spec.width, spec.height, spec.fmt);

    vih->rcSource.left = 0;
    vih->rcSource.top = 0;
    vih->rcSource.right = spec.width;
    vih->rcSource.bottom = spec.height;
    vih->rcTarget = vih->rcSource;
    vih->AvgTimePerFrame = frameTime;
    double fps = frameTime > 0 ? (10000000.0 / (double)frameTime) : (double)spec.fps;
    vih->dwBitRate = (DWORD)((double)imgSize * 8.0 * fps);

    vih->bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    vih->bmiHeader.biWidth = spec.width;
    vih->bmiHeader.biHeight = (spec.fmt == FMT_RGB32 && !bottomUpRgb) ? -spec.height : spec.height;
    vih->bmiHeader.biPlanes = 1;
    vih->bmiHeader.biSizeImage = imgSize;

    outMt->majortype = MEDIATYPE_Video;
    outMt->bFixedSizeSamples = TRUE;
    outMt->bTemporalCompression = FALSE;
    outMt->lSampleSize = imgSize;
    outMt->formattype = FORMAT_VideoInfo;
    outMt->cbFormat = sizeof(VIDEOINFOHEADER);
    outMt->pbFormat = (BYTE*)vih;

    if (spec.fmt == FMT_NV12) {
        outMt->subtype = kSubtypeNV12;
        vih->bmiHeader.biBitCount = 12;
        vih->bmiHeader.biCompression = MAKEFOURCC('N', 'V', '1', '2');
    } else if (spec.fmt == FMT_YUY2) {
        outMt->subtype = kSubtypeYUY2;
        vih->bmiHeader.biBitCount = 16;
        vih->bmiHeader.biCompression = MAKEFOURCC('Y', 'U', 'Y', '2');
    } else {
        outMt->subtype = kSubtypeRGB32;
        vih->bmiHeader.biBitCount = 32;
        vih->bmiHeader.biCompression = BI_RGB;
    }
    return S_OK;
}

static bool ParseAndValidateMediaType(const AM_MEDIA_TYPE* pmt, ParsedFormat* outFmt) {
    if (!pmt) return false;
    if (!IsEqualGUID(pmt->majortype, MEDIATYPE_Video)) return false;

    PixelFmt fmt;
    if (IsEqualGUID(pmt->subtype, kSubtypeNV12)) fmt = FMT_NV12;
    else if (IsEqualGUID(pmt->subtype, kSubtypeYUY2)) fmt = FMT_YUY2;
    else if (IsEqualGUID(pmt->subtype, kSubtypeRGB32)) fmt = FMT_RGB32;
    else return false;

    BITMAPINFOHEADER* bih = NULL;
    REFERENCE_TIME avgTime = kDefaultFrameTime;
    if (IsEqualGUID(pmt->formattype, FORMAT_VideoInfo) &&
        pmt->pbFormat != NULL && pmt->cbFormat >= sizeof(VIDEOINFOHEADER)) {
        VIDEOINFOHEADER* vih = (VIDEOINFOHEADER*)pmt->pbFormat;
        bih = &vih->bmiHeader;
        if (vih->AvgTimePerFrame > 0) avgTime = vih->AvgTimePerFrame;
    } else if (IsEqualGUID(pmt->formattype, FORMAT_VideoInfo2) &&
               pmt->pbFormat != NULL && pmt->cbFormat >= sizeof(VIDEOINFOHEADER2)) {
        VIDEOINFOHEADER2* vih2 = (VIDEOINFOHEADER2*)pmt->pbFormat;
        bih = &vih2->bmiHeader;
        if (vih2->AvgTimePerFrame > 0) avgTime = vih2->AvgTimePerFrame;
    } else {
        return false;
    }

    int w = (int)bih->biWidth;
    int rawH = (int)bih->biHeight;
    int h = rawH < 0 ? -rawH : rawH;
    bool supportedSize = (w == 1280 && h == 720) || (w == 1920 && h == 1080);
    if (!supportedSize) return false;

    // Clamp frame interval to 15..60 fps
    if (avgTime < 166667LL) avgTime = 166667LL;
    if (avgTime > 666667LL) avgTime = 666667LL;

    if (outFmt) {
        outFmt->width = w;
        outFmt->height = h;
        outFmt->fmt = fmt;
        outFmt->bottomUp = (rawH > 0);
        outFmt->avgTimePerFrame = avgTime;
        outFmt->sampleBytes = SampleBytesFor(w, h, fmt);
    }
    return true;
}

static void FillStreamConfigCaps(const CapSpec& spec, VIDEO_STREAM_CONFIG_CAPS* caps) {
    if (!caps) return;
    ZeroMemory(caps, sizeof(*caps));
    caps->guid = FORMAT_VideoInfo;
    caps->VideoStandard = AnalogVideo_None;
    caps->InputSize.cx = spec.width;
    caps->InputSize.cy = spec.height;
    caps->MinCroppingSize = caps->InputSize;
    caps->MaxCroppingSize = caps->InputSize;
    caps->CropGranularityX = 1;
    caps->CropGranularityY = 1;
    caps->CropAlignX = 1;
    caps->CropAlignY = 1;
    caps->MinOutputSize = caps->InputSize;
    caps->MaxOutputSize = caps->InputSize;
    caps->OutputGranularityX = 1;
    caps->OutputGranularityY = 1;
    caps->StretchTapsX = 1;
    caps->StretchTapsY = 1;
    caps->ShrinkTapsX = 1;
    caps->ShrinkTapsY = 1;
    caps->MinFrameInterval = 166667LL; // 60 fps
    caps->MaxFrameInterval = 666667LL; // 15 fps
    DWORD imgSize = SampleBytesFor(spec.width, spec.height, spec.fmt);
    caps->MinBitsPerSecond = (LONG)((double)imgSize * 8.0 * 15.0);
    caps->MaxBitsPerSecond = (LONG)((double)imgSize * 8.0 * 60.0);
}

// ---------------------------------------------------------------------------
// Shared-memory ring reader ('LunaSyncFrames', LBR1)
// ---------------------------------------------------------------------------
class RingReader {
public:
    RingReader() : m_hMap(NULL), m_base(NULL), m_viewSize(0) {}
    ~RingReader() { Close(); }

    void Close() {
        if (m_base) {
            UnmapViewOfFile(m_base);
            m_base = NULL;
        }
        if (m_hMap) {
            CloseHandle(m_hMap);
            m_hMap = NULL;
        }
        m_viewSize = 0;
    }

    bool EnsureOpen() {
        if (m_base) return true;
        const wchar_t* names[2] = { kLunaSyncRingName, L"Global\\LunaSyncFrames" };
        for (int i = 0; i < 2; ++i) {
            HANDLE h = OpenFileMappingW(FILE_MAP_READ, FALSE, names[i]);
            if (!h) continue;

            const LunaSyncRingHeader* probe = (const LunaSyncRingHeader*)
                MapViewOfFile(h, FILE_MAP_READ, 0, 0, sizeof(LunaSyncRingHeader));
            if (!probe) {
                CloseHandle(h);
                continue;
            }
            bool valid = (probe->magic == kLunaSyncRingMagic &&
                          probe->slots > 0 && probe->frameBytes > 0);
            size_t minNeed = valid
                ? (size_t)kLunaSyncRingHeaderBytes + (size_t)probe->frameBytes * (size_t)probe->slots
                : 0u;
            UnmapViewOfFile(probe);
            if (!valid) {
                CloseHandle(h);
                continue;
            }

            // Try mapping the full 1080p capacity first; fall back to current size.
            size_t want = kLunaSyncMappingBytes > minNeed ? kLunaSyncMappingBytes : minNeed;
            const unsigned char* base = (const unsigned char*)MapViewOfFile(h, FILE_MAP_READ, 0, 0, want);
            if (!base) {
                want = minNeed;
                base = (const unsigned char*)MapViewOfFile(h, FILE_MAP_READ, 0, 0, want);
            }
            if (!base) {
                CloseHandle(h);
                continue;
            }
            m_hMap = h;
            m_base = base;
            m_viewSize = want;
            return true;
        }
        return false;
    }

    bool ReadLatest(std::vector<unsigned char>& dst, int& outW, int& outH, int& outStride, int64_t& outTs) {
        if (!EnsureOpen()) return false;

        const volatile LunaSyncRingHeader* hdr = (const volatile LunaSyncRingHeader*)m_base;
        if (hdr->magic != kLunaSyncRingMagic) return false;

        for (int attempt = 0; attempt < 16; ++attempt) {
            int64_t s1 = hdr->writeSeq;
            MemoryBarrier();
            if (s1 <= 0) return false;

            int w = hdr->width;
            int h = hdr->height;
            int stride = hdr->stride;
            int fb = hdr->frameBytes;
            int slots = hdr->slots;
            int64_t ts = hdr->timestampMs;

            if (w <= 0 || h <= 0 || stride < w || slots <= 0) return false;
            if (fb != stride * h * 3 / 2) return false;
            size_t need = (size_t)kLunaSyncRingHeaderBytes + (size_t)fb * (size_t)slots;
            if (need > m_viewSize) {
                Close();
                if (!EnsureOpen()) return false;
                hdr = (const volatile LunaSyncRingHeader*)m_base;
                continue;
            }

            int slot = (int)((s1 - 1) % slots);
            const unsigned char* src = m_base + kLunaSyncRingHeaderBytes + (size_t)slot * (size_t)fb;
            if (dst.size() < (size_t)fb) dst.resize((size_t)fb);
            memcpy(dst.data(), src, (size_t)fb);

            MemoryBarrier();
            int64_t s2 = hdr->writeSeq;
            if (s1 == s2 && hdr->width == w && hdr->height == h && hdr->stride == stride) {
                outW = w;
                outH = h;
                outStride = stride;
                outTs = ts;
                return true;
            }
        }
        return false;
    }

private:
    HANDLE m_hMap;
    const unsigned char* m_base;
    size_t m_viewSize;
};

// ---------------------------------------------------------------------------
// Image scaling, standby generation, and pixel format conversion
// ---------------------------------------------------------------------------
static void FillStandbyNv12(unsigned char* dst, int w, int h) {
    const size_t yBytes = (size_t)w * (size_t)h;
    const size_t uvBytes = yBytes / 2u;
    // Clean dark slate background (Y=24, U=130, V=126) with subtle centered bar.
    memset(dst, 24, yBytes);
    for (size_t i = 0; i < uvBytes; i += 2) {
        dst[yBytes + i] = 130;
        dst[yBytes + i + 1] = 126;
    }
    int barTop = h / 2 - h / 24;
    int barBot = h / 2 + h / 24;
    int barLeft = w / 4;
    int barRight = w - w / 4;
    for (int y = barTop; y < barBot; ++y) {
        memset(dst + (size_t)y * (size_t)w + barLeft, 48, (size_t)(barRight - barLeft));
    }
}

static void ScaleNv12Nearest(
    const unsigned char* src, int sw, int sh, int sStride,
    unsigned char* dst, int dw, int dh)
{
    if (sw == dw && sh == dh && sStride == dw) {
        memcpy(dst, src, (size_t)dw * (size_t)dh * 3u / 2u);
        return;
    }
    // Scale Y plane
    for (int y = 0; y < dh; ++y) {
        int sy = (int)(((int64_t)y * sh) / dh);
        const unsigned char* sRow = src + (size_t)sy * (size_t)sStride;
        unsigned char* dRow = dst + (size_t)y * (size_t)dw;
        if (sw == dw) {
            memcpy(dRow, sRow, (size_t)dw);
        } else {
            for (int x = 0; x < dw; ++x) {
                int sx = (int)(((int64_t)x * sw) / dw);
                dRow[x] = sRow[sx];
            }
        }
    }
    // Scale UV interleaved plane
    const unsigned char* sUv = src + (size_t)sStride * (size_t)sh;
    unsigned char* dUv = dst + (size_t)dw * (size_t)dh;
    int sh2 = sh / 2;
    int dh2 = dh / 2;
    int sw2 = sw / 2;
    int dw2 = dw / 2;
    for (int y = 0; y < dh2; ++y) {
        int sy = (int)(((int64_t)y * sh2) / dh2);
        const unsigned char* sRow = sUv + (size_t)sy * (size_t)sStride;
        unsigned char* dRow = dUv + (size_t)y * (size_t)dw;
        for (int x = 0; x < dw2; ++x) {
            int sx = (int)(((int64_t)x * sw2) / dw2);
            dRow[x * 2] = sRow[sx * 2];
            dRow[x * 2 + 1] = sRow[sx * 2 + 1];
        }
    }
}

static void ConvertNv12ToYuy2(const unsigned char* nv12, int w, int h, unsigned char* yuy2) {
    const unsigned char* uvPlane = nv12 + (size_t)w * (size_t)h;
    for (int y = 0; y < h; ++y) {
        const unsigned char* yRow = nv12 + (size_t)y * (size_t)w;
        const unsigned char* uvRow = uvPlane + (size_t)(y >> 1) * (size_t)w;
        unsigned char* out = yuy2 + (size_t)y * (size_t)w * 2u;
        for (int x = 0; x < w; x += 2) {
            out[x * 2 + 0] = yRow[x];
            out[x * 2 + 1] = uvRow[x];
            out[x * 2 + 2] = yRow[x + 1];
            out[x * 2 + 3] = uvRow[x + 1];
        }
    }
}

static inline unsigned char ClampByte(int v) {
    return (unsigned char)(v < 0 ? 0 : (v > 255 ? 255 : v));
}

static void ConvertNv12ToRgb32(const unsigned char* nv12, int w, int h, bool bottomUp, unsigned char* bgra) {
    const unsigned char* uvPlane = nv12 + (size_t)w * (size_t)h;
    for (int y = 0; y < h; ++y) {
        const unsigned char* yRow = nv12 + (size_t)y * (size_t)w;
        const unsigned char* uvRow = uvPlane + (size_t)(y >> 1) * (size_t)w;
        int dstY = bottomUp ? (h - 1 - y) : y;
        unsigned char* out = bgra + (size_t)dstY * (size_t)w * 4u;
        for (int x = 0; x < w; ++x) {
            int Y = (int)yRow[x];
            int U = (int)uvRow[(x & ~1)] - 128;
            int V = (int)uvRow[(x & ~1) + 1] - 128;
            int c = Y - 16;
            if (c < 0) c = 0;
            // BT.709 limited range
            int r = (298 * c + 459 * V + 128) >> 8;
            int g = (298 * c - 55 * U - 136 * V + 128) >> 8;
            int b = (298 * c + 541 * U + 128) >> 8;
            out[x * 4 + 0] = ClampByte(b);
            out[x * 4 + 1] = ClampByte(g);
            out[x * 4 + 2] = ClampByte(r);
            out[x * 4 + 3] = 255;
        }
    }
}

// ---------------------------------------------------------------------------
// Forward declarations
// ---------------------------------------------------------------------------
class CLunaSyncFilter;
class CLunaSyncPin;

// ---------------------------------------------------------------------------
// IEnumMediaTypes implementation
// ---------------------------------------------------------------------------
class CLunaSyncEnumMediaTypes : public IEnumMediaTypes {
public:
    CLunaSyncEnumMediaTypes(int preferredIdx, int pos = 0)
        : m_ref(1), m_preferred(preferredIdx), m_pos(pos)
    {
        InterlockedIncrement(&g_dllRefCount);
    }

    ~CLunaSyncEnumMediaTypes() {
        InterlockedDecrement(&g_dllRefCount);
    }

    STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == IID_IUnknown || riid == IID_IEnumMediaTypes) {
            *ppv = static_cast<IEnumMediaTypes*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = NULL;
        return E_NOINTERFACE;
    }
    STDMETHODIMP_(ULONG) AddRef() override { return (ULONG)InterlockedIncrement(&m_ref); }
    STDMETHODIMP_(ULONG) Release() override {
        ULONG n = (ULONG)InterlockedDecrement(&m_ref);
        if (n == 0) delete this;
        return n;
    }

    STDMETHODIMP Next(ULONG cMediaTypes, AM_MEDIA_TYPE** ppMediaTypes, ULONG* pcFetched) override {
        if (!ppMediaTypes) return E_POINTER;
        if (cMediaTypes != 1 && !pcFetched) return E_POINTER;
        ULONG fetched = 0;
        while (fetched < cMediaTypes && m_pos < kCapsCount) {
            int capIdx = IndexAt(m_pos);
            AM_MEDIA_TYPE* mt = (AM_MEDIA_TYPE*)CoTaskMemAlloc(sizeof(AM_MEDIA_TYPE));
            if (!mt) {
                for (ULONG j = 0; j < fetched; ++j) {
                    FreeMediaTypeContents(*ppMediaTypes[j]);
                    CoTaskMemFree(ppMediaTypes[j]);
                }
                if (pcFetched) *pcFetched = 0;
                return E_OUTOFMEMORY;
            }
            HRESULT hr = BuildMediaTypeForSpec(kCaps[capIdx], true, kDefaultFrameTime, mt);
            if (FAILED(hr)) {
                CoTaskMemFree(mt);
                for (ULONG j = 0; j < fetched; ++j) {
                    FreeMediaTypeContents(*ppMediaTypes[j]);
                    CoTaskMemFree(ppMediaTypes[j]);
                }
                if (pcFetched) *pcFetched = 0;
                return hr;
            }
            ppMediaTypes[fetched++] = mt;
            m_pos++;
        }
        if (pcFetched) *pcFetched = fetched;
        return (fetched == cMediaTypes) ? S_OK : S_FALSE;
    }

    STDMETHODIMP Skip(ULONG cMediaTypes) override {
        m_pos += (int)cMediaTypes;
        if (m_pos > kCapsCount) {
            m_pos = kCapsCount;
            return S_FALSE;
        }
        return S_OK;
    }

    STDMETHODIMP Reset() override {
        m_pos = 0;
        return S_OK;
    }

    STDMETHODIMP Clone(IEnumMediaTypes** ppEnum) override {
        if (!ppEnum) return E_POINTER;
        *ppEnum = new CLunaSyncEnumMediaTypes(m_preferred, m_pos);
        return S_OK;
    }

private:
    int IndexAt(int orderPos) const {
        if (m_preferred <= 0 || m_preferred >= kCapsCount) return orderPos;
        if (orderPos == 0) return m_preferred;
        if (orderPos <= m_preferred) return orderPos - 1;
        return orderPos;
    }

    volatile LONG m_ref;
    int m_preferred;
    int m_pos;
};

// ---------------------------------------------------------------------------
// IEnumPins implementation
// ---------------------------------------------------------------------------
class CLunaSyncEnumPins : public IEnumPins {
public:
    CLunaSyncEnumPins(IBaseFilter* filter, IPin* pin, int pos = 0)
        : m_ref(1), m_filter(filter), m_pin(pin), m_pos(pos)
    {
        InterlockedIncrement(&g_dllRefCount);
        if (m_filter) m_filter->AddRef();
    }

    ~CLunaSyncEnumPins() {
        if (m_filter) m_filter->Release();
        InterlockedDecrement(&g_dllRefCount);
    }

    STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == IID_IUnknown || riid == IID_IEnumPins) {
            *ppv = static_cast<IEnumPins*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = NULL;
        return E_NOINTERFACE;
    }
    STDMETHODIMP_(ULONG) AddRef() override { return (ULONG)InterlockedIncrement(&m_ref); }
    STDMETHODIMP_(ULONG) Release() override {
        ULONG n = (ULONG)InterlockedDecrement(&m_ref);
        if (n == 0) delete this;
        return n;
    }

    STDMETHODIMP Next(ULONG cPins, IPin** ppPins, ULONG* pcFetched) override {
        if (!ppPins) return E_POINTER;
        if (cPins != 1 && !pcFetched) return E_POINTER;
        ULONG fetched = 0;
        if (cPins > 0 && m_pos == 0 && m_pin) {
            m_pin->AddRef();
            ppPins[0] = m_pin;
            fetched = 1;
            m_pos = 1;
        }
        if (pcFetched) *pcFetched = fetched;
        return (fetched == cPins) ? S_OK : S_FALSE;
    }

    STDMETHODIMP Skip(ULONG cPins) override {
        m_pos += (int)cPins;
        if (m_pos > 1) {
            m_pos = 1;
            return S_FALSE;
        }
        return S_OK;
    }

    STDMETHODIMP Reset() override {
        m_pos = 0;
        return S_OK;
    }

    STDMETHODIMP Clone(IEnumPins** ppEnum) override {
        if (!ppEnum) return E_POINTER;
        *ppEnum = new CLunaSyncEnumPins(m_filter, m_pin, m_pos);
        return S_OK;
    }

private:
    volatile LONG m_ref;
    IBaseFilter* m_filter;
    IPin* m_pin;
    int m_pos;
};

// ---------------------------------------------------------------------------
// Output Capture Pin: IPin, IAMStreamConfig, IKsPropertySet, IQualityControl
// ---------------------------------------------------------------------------
class CLunaSyncPin : public IPin, public IAMStreamConfig, public IKsPropertySet, public IQualityControl {
public:
    explicit CLunaSyncPin(CLunaSyncFilter* filter);
    ~CLunaSyncPin();

    // IUnknown (delegates refcount to parent filter)
    STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override;
    STDMETHODIMP_(ULONG) AddRef() override;
    STDMETHODIMP_(ULONG) Release() override;

    // IPin
    STDMETHODIMP Connect(IPin* pReceivePin, const AM_MEDIA_TYPE* pmt) override;
    STDMETHODIMP ReceiveConnection(IPin* pConnector, const AM_MEDIA_TYPE* pmt) override;
    STDMETHODIMP Disconnect() override;
    STDMETHODIMP ConnectedTo(IPin** pPin) override;
    STDMETHODIMP ConnectionMediaType(AM_MEDIA_TYPE* pmt) override;
    STDMETHODIMP QueryPinInfo(PIN_INFO* pInfo) override;
    STDMETHODIMP QueryDirection(PIN_DIRECTION* pPinDir) override;
    STDMETHODIMP QueryId(LPWSTR* Id) override;
    STDMETHODIMP QueryAccept(const AM_MEDIA_TYPE* pmt) override;
    STDMETHODIMP EnumMediaTypes(IEnumMediaTypes** ppEnum) override;
    STDMETHODIMP QueryInternalConnections(IPin** apPin, ULONG* nPin) override;
    STDMETHODIMP EndOfStream() override;
    STDMETHODIMP BeginFlush() override;
    STDMETHODIMP EndFlush() override;
    STDMETHODIMP NewSegment(REFERENCE_TIME tStart, REFERENCE_TIME tStop, double dRate) override;

    // IAMStreamConfig
    STDMETHODIMP SetFormat(AM_MEDIA_TYPE* pmt) override;
    STDMETHODIMP GetFormat(AM_MEDIA_TYPE** ppmt) override;
    STDMETHODIMP GetNumberOfCapabilities(int* piCount, int* piSize) override;
    STDMETHODIMP GetStreamCaps(int iIndex, AM_MEDIA_TYPE** ppmt, BYTE* pSCC) override;

    // IKsPropertySet (PIN_CATEGORY_CAPTURE)
    STDMETHODIMP Set(REFGUID guidPropSet, DWORD dwPropID, LPVOID pInstanceData,
                     DWORD cbInstanceData, LPVOID pPropData, DWORD cbPropData) override;
    STDMETHODIMP Get(REFGUID guidPropSet, DWORD dwPropID, LPVOID pInstanceData,
                     DWORD cbInstanceData, LPVOID pPropData, DWORD cbPropData,
                     DWORD* pcbReturned) override;
    STDMETHODIMP QuerySupported(REFGUID guidPropSet, DWORD dwPropID, DWORD* pTypeSupport) override;

    // IQualityControl
    STDMETHODIMP Notify(IBaseFilter* pSelf, Quality q) override { return S_OK; }
    STDMETHODIMP SetSink(IQualityControl* piqc) override { return S_OK; }

    // Internal lifecycle helpers called by CLunaSyncFilter
    HRESULT ActivateLocked();
    void PrepareDeactivateLocked(HANDLE* outThread, HANDLE* outStopEvent, IMemAllocator** outAlloc);
    void FinishDeactivateUnlocked(HANDLE hThread, HANDLE hStopEvent, IMemAllocator* pAlloc);
    bool IsConnectedLocked() const { return m_connected != NULL; }

private:
    HRESULT TryConnectWithTypeLocked(IPin* pReceivePin, const AM_MEDIA_TYPE& mt, const ParsedFormat& parsed);
    static DWORD WINAPI StreamThreadProc(LPVOID param);
    void StreamLoop();

    CLunaSyncFilter* m_filter;
    IPin* m_connected;
    IMemInputPin* m_memInput;
    IMemAllocator* m_alloc;
    AM_MEDIA_TYPE m_connectedMt;
    bool m_hasConnectedMt;

    int m_preferredIdx;
    AM_MEDIA_TYPE m_preferredMt;
    bool m_hasPreferredMt;
    ParsedFormat m_activeFmt;

    HANDLE m_hThread;
    HANDLE m_hStopEvent;
};

// ---------------------------------------------------------------------------
// Source Filter: IBaseFilter, IAMFilterMiscFlags, IAMStreamConfig (delegates)
// ---------------------------------------------------------------------------
class CLunaSyncFilter : public IBaseFilter, public IAMFilterMiscFlags, public IAMStreamConfig {
public:
    CLunaSyncFilter()
        : m_ref(1), m_state(State_Stopped), m_clock(NULL), m_graph(NULL), m_tStart(0), m_pin(this)
    {
        InitializeCriticalSection(&m_cs);
        m_name[0] = L'\0';
        InterlockedIncrement(&g_dllRefCount);
    }

    ~CLunaSyncFilter() {
        Stop();
        EnterCriticalSection(&m_cs);
        if (m_clock) {
            m_clock->Release();
            m_clock = NULL;
        }
        LeaveCriticalSection(&m_cs);
        DeleteCriticalSection(&m_cs);
        InterlockedDecrement(&g_dllRefCount);
    }

    CRITICAL_SECTION* Lock() { return &m_cs; }
    FILTER_STATE StateLocked() const { return m_state; }

    // IUnknown
    STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == IID_IUnknown || riid == IID_IPersist ||
            riid == IID_IMediaFilter || riid == IID_IBaseFilter) {
            *ppv = static_cast<IBaseFilter*>(this);
            AddRef();
            return S_OK;
        }
        if (riid == IID_IAMFilterMiscFlags) {
            *ppv = static_cast<IAMFilterMiscFlags*>(this);
            AddRef();
            return S_OK;
        }
        if (riid == IID_IAMStreamConfig) {
            *ppv = static_cast<IAMStreamConfig*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = NULL;
        return E_NOINTERFACE;
    }
    STDMETHODIMP_(ULONG) AddRef() override { return (ULONG)InterlockedIncrement(&m_ref); }
    STDMETHODIMP_(ULONG) Release() override {
        ULONG n = (ULONG)InterlockedDecrement(&m_ref);
        if (n == 0) delete this;
        return n;
    }

    // IPersist
    STDMETHODIMP GetClassID(CLSID* pClassID) override {
        if (!pClassID) return E_POINTER;
        *pClassID = CLSID_LunaSyncVirtualCam;
        return S_OK;
    }

    // IMediaFilter
    STDMETHODIMP Stop() override {
        HANDLE hThread = NULL;
        HANDLE hStop = NULL;
        IMemAllocator* pAlloc = NULL;

        EnterCriticalSection(&m_cs);
        m_state = State_Stopped;
        m_pin.PrepareDeactivateLocked(&hThread, &hStop, &pAlloc);
        LeaveCriticalSection(&m_cs);

        m_pin.FinishDeactivateUnlocked(hThread, hStop, pAlloc);
        return S_OK;
    }

    STDMETHODIMP Pause() override {
        EnterCriticalSection(&m_cs);
        HRESULT hr = S_OK;
        if (m_state == State_Stopped) {
            m_state = State_Paused;
            if (m_pin.IsConnectedLocked()) {
                hr = m_pin.ActivateLocked();
            }
        } else {
            m_state = State_Paused;
        }
        LeaveCriticalSection(&m_cs);
        return hr;
    }

    STDMETHODIMP Run(REFERENCE_TIME tStart) override {
        EnterCriticalSection(&m_cs);
        m_tStart = tStart;
        HRESULT hr = S_OK;
        if (m_state == State_Stopped) {
            m_state = State_Running;
            if (m_pin.IsConnectedLocked()) {
                hr = m_pin.ActivateLocked();
            }
        } else {
            m_state = State_Running;
        }
        LeaveCriticalSection(&m_cs);
        return hr;
    }

    STDMETHODIMP GetState(DWORD, FILTER_STATE* State) override {
        if (!State) return E_POINTER;
        EnterCriticalSection(&m_cs);
        *State = m_state;
        HRESULT hr = (m_state == State_Paused) ? VFW_S_CANT_CUE : S_OK;
        LeaveCriticalSection(&m_cs);
        return hr;
    }

    STDMETHODIMP SetSyncSource(IReferenceClock* pClock) override {
        EnterCriticalSection(&m_cs);
        if (m_clock) m_clock->Release();
        m_clock = pClock;
        if (m_clock) m_clock->AddRef();
        LeaveCriticalSection(&m_cs);
        return S_OK;
    }

    STDMETHODIMP GetSyncSource(IReferenceClock** pClock) override {
        if (!pClock) return E_POINTER;
        EnterCriticalSection(&m_cs);
        *pClock = m_clock;
        if (m_clock) m_clock->AddRef();
        LeaveCriticalSection(&m_cs);
        return S_OK;
    }

    // IBaseFilter
    STDMETHODIMP EnumPins(IEnumPins** ppEnum) override {
        if (!ppEnum) return E_POINTER;
        *ppEnum = new CLunaSyncEnumPins(static_cast<IBaseFilter*>(this), static_cast<IPin*>(&m_pin));
        return S_OK;
    }

    STDMETHODIMP FindPin(LPCWSTR Id, IPin** ppPin) override {
        if (!ppPin) return E_POINTER;
        if (Id && wcscmp(Id, kPinName) == 0) {
            *ppPin = static_cast<IPin*>(&m_pin);
            (*ppPin)->AddRef();
            return S_OK;
        }
        *ppPin = NULL;
        return VFW_E_NOT_FOUND;
    }

    STDMETHODIMP QueryFilterInfo(FILTER_INFO* pInfo) override {
        if (!pInfo) return E_POINTER;
        EnterCriticalSection(&m_cs);
        wcsncpy_s(pInfo->achName, MAX_FILTER_NAME, m_name, _TRUNCATE);
        pInfo->pGraph = m_graph;
        if (m_graph) m_graph->AddRef();
        LeaveCriticalSection(&m_cs);
        return S_OK;
    }

    STDMETHODIMP JoinFilterGraph(IFilterGraph* pGraph, LPCWSTR pName) override {
        EnterCriticalSection(&m_cs);
        m_graph = pGraph; // Weak reference per DirectShow spec (no AddRef)
        if (pName) {
            wcsncpy_s(m_name, MAX_FILTER_NAME, pName, _TRUNCATE);
        } else {
            m_name[0] = L'\0';
        }
        LeaveCriticalSection(&m_cs);
        return S_OK;
    }

    STDMETHODIMP QueryVendorInfo(LPWSTR* pVendorInfo) override {
        if (!pVendorInfo) return E_POINTER;
        const wchar_t* vendor = L"LunaSync";
        size_t bytes = (wcslen(vendor) + 1) * sizeof(wchar_t);
        *pVendorInfo = (LPWSTR)CoTaskMemAlloc(bytes);
        if (!*pVendorInfo) return E_OUTOFMEMORY;
        memcpy(*pVendorInfo, vendor, bytes);
        return S_OK;
    }

    // IAMFilterMiscFlags
    STDMETHODIMP_(ULONG) GetMiscFlags() override {
        return AM_FILTER_MISC_FLAGS_IS_SOURCE;
    }

    // IAMStreamConfig (forwards to output pin)
    STDMETHODIMP SetFormat(AM_MEDIA_TYPE* pmt) override { return m_pin.SetFormat(pmt); }
    STDMETHODIMP GetFormat(AM_MEDIA_TYPE** ppmt) override { return m_pin.GetFormat(ppmt); }
    STDMETHODIMP GetNumberOfCapabilities(int* piCount, int* piSize) override {
        return m_pin.GetNumberOfCapabilities(piCount, piSize);
    }
    STDMETHODIMP GetStreamCaps(int iIndex, AM_MEDIA_TYPE** ppmt, BYTE* pSCC) override {
        return m_pin.GetStreamCaps(iIndex, ppmt, pSCC);
    }

private:
    volatile LONG m_ref;
    CRITICAL_SECTION m_cs;
    FILTER_STATE m_state;
    IReferenceClock* m_clock;
    IFilterGraph* m_graph;
    WCHAR m_name[MAX_FILTER_NAME];
    REFERENCE_TIME m_tStart;
    CLunaSyncPin m_pin;
};

// ---------------------------------------------------------------------------
// CLunaSyncPin implementation
// ---------------------------------------------------------------------------
CLunaSyncPin::CLunaSyncPin(CLunaSyncFilter* filter)
    : m_filter(filter),
      m_connected(NULL),
      m_memInput(NULL),
      m_alloc(NULL),
      m_hasConnectedMt(false),
      m_preferredIdx(0),
      m_hasPreferredMt(false),
      m_hThread(NULL),
      m_hStopEvent(NULL)
{
    ZeroMemory(&m_connectedMt, sizeof(m_connectedMt));
    ZeroMemory(&m_preferredMt, sizeof(m_preferredMt));
    m_activeFmt.width = kCaps[0].width;
    m_activeFmt.height = kCaps[0].height;
    m_activeFmt.fmt = kCaps[0].fmt;
    m_activeFmt.bottomUp = true;
    m_activeFmt.avgTimePerFrame = kDefaultFrameTime;
    m_activeFmt.sampleBytes = SampleBytesFor(kCaps[0].width, kCaps[0].height, kCaps[0].fmt);
    if (SUCCEEDED(BuildMediaTypeForSpec(kCaps[0], true, kDefaultFrameTime, &m_preferredMt))) {
        m_hasPreferredMt = true;
    }
}

CLunaSyncPin::~CLunaSyncPin() {
    if (m_hasConnectedMt) {
        FreeMediaTypeContents(m_connectedMt);
        m_hasConnectedMt = false;
    }
    if (m_hasPreferredMt) {
        FreeMediaTypeContents(m_preferredMt);
        m_hasPreferredMt = false;
    }
    if (m_alloc) { m_alloc->Release(); m_alloc = NULL; }
    if (m_memInput) { m_memInput->Release(); m_memInput = NULL; }
    if (m_connected) { m_connected->Release(); m_connected = NULL; }
    if (m_hStopEvent) { CloseHandle(m_hStopEvent); m_hStopEvent = NULL; }
    if (m_hThread) { CloseHandle(m_hThread); m_hThread = NULL; }
}

STDMETHODIMP CLunaSyncPin::QueryInterface(REFIID riid, void** ppv) {
    if (!ppv) return E_POINTER;
    if (riid == IID_IUnknown || riid == IID_IPin) {
        *ppv = static_cast<IPin*>(this);
        AddRef();
        return S_OK;
    }
    if (riid == IID_IAMStreamConfig) {
        *ppv = static_cast<IAMStreamConfig*>(this);
        AddRef();
        return S_OK;
    }
    if (riid == IID_IKsPropertySet) {
        *ppv = static_cast<IKsPropertySet*>(this);
        AddRef();
        return S_OK;
    }
    if (riid == IID_IQualityControl) {
        *ppv = static_cast<IQualityControl*>(this);
        AddRef();
        return S_OK;
    }
    *ppv = NULL;
    return E_NOINTERFACE;
}

STDMETHODIMP_(ULONG) CLunaSyncPin::AddRef() { return m_filter->AddRef(); }
STDMETHODIMP_(ULONG) CLunaSyncPin::Release() { return m_filter->Release(); }

HRESULT CLunaSyncPin::TryConnectWithTypeLocked(IPin* pReceivePin, const AM_MEDIA_TYPE& mt, const ParsedFormat& parsed) {
    HRESULT hr = pReceivePin->ReceiveConnection(static_cast<IPin*>(this), &mt);
    if (FAILED(hr)) return hr;

    IMemInputPin* pMemInput = NULL;
    hr = pReceivePin->QueryInterface(IID_IMemInputPin, (void**)&pMemInput);
    if (FAILED(hr) || !pMemInput) {
        pReceivePin->Disconnect();
        return FAILED(hr) ? hr : E_NOINTERFACE;
    }

    IMemAllocator* pAlloc = NULL;
    hr = pMemInput->GetAllocator(&pAlloc);
    if (FAILED(hr) || !pAlloc) {
        hr = CoCreateInstance(CLSID_MemoryAllocator, NULL, CLSCTX_INPROC_SERVER,
                              IID_IMemAllocator, (void**)&pAlloc);
    }
    if (FAILED(hr) || !pAlloc) {
        pMemInput->Release();
        pReceivePin->Disconnect();
        return FAILED(hr) ? hr : E_OUTOFMEMORY;
    }

    ALLOCATOR_PROPERTIES req;
    ZeroMemory(&req, sizeof(req));
    pMemInput->GetAllocatorRequirements(&req);
    if (req.cBuffers < 3) req.cBuffers = 3;
    if (req.cbBuffer < (long)parsed.sampleBytes) req.cbBuffer = (long)parsed.sampleBytes;
    if (req.cbAlign < 1) req.cbAlign = 1;

    ALLOCATOR_PROPERTIES actual;
    ZeroMemory(&actual, sizeof(actual));
    hr = pAlloc->SetProperties(&req, &actual);
    if (FAILED(hr) || actual.cbBuffer < (long)parsed.sampleBytes) {
        pAlloc->Release();
        pMemInput->Release();
        pReceivePin->Disconnect();
        return FAILED(hr) ? hr : VFW_E_BUFFERS_OUTSTANDING;
    }

    hr = pMemInput->NotifyAllocator(pAlloc, FALSE);
    if (FAILED(hr)) {
        pAlloc->Release();
        pMemInput->Release();
        pReceivePin->Disconnect();
        return hr;
    }

    if (m_hasConnectedMt) {
        FreeMediaTypeContents(m_connectedMt);
        m_hasConnectedMt = false;
    }
    hr = CopyMediaTypeDeep(&m_connectedMt, &mt);
    if (FAILED(hr)) {
        pAlloc->Release();
        pMemInput->Release();
        pReceivePin->Disconnect();
        return hr;
    }
    m_hasConnectedMt = true;
    m_activeFmt = parsed;
    m_connected = pReceivePin;
    m_connected->AddRef();
    m_memInput = pMemInput;
    m_alloc = pAlloc;
    return S_OK;
}

STDMETHODIMP CLunaSyncPin::Connect(IPin* pReceivePin, const AM_MEDIA_TYPE* pmt) {
    if (!pReceivePin) return E_POINTER;

    EnterCriticalSection(m_filter->Lock());
    if (m_connected) {
        LeaveCriticalSection(m_filter->Lock());
        return VFW_E_ALREADY_CONNECTED;
    }
    if (m_filter->StateLocked() != State_Stopped) {
        LeaveCriticalSection(m_filter->Lock());
        return VFW_E_NOT_STOPPED;
    }

    // 1. If a full media type is specified, try it directly.
    if (pmt && !IsEqualGUID(pmt->majortype, GUID_NULL) &&
        !IsEqualGUID(pmt->subtype, GUID_NULL) && pmt->pbFormat != NULL) {
        ParsedFormat parsed;
        if (!ParseAndValidateMediaType(pmt, &parsed)) {
            LeaveCriticalSection(m_filter->Lock());
            return VFW_E_TYPE_NOT_ACCEPTED;
        }
        HRESULT hr = TryConnectWithTypeLocked(pReceivePin, *pmt, parsed);
        LeaveCriticalSection(m_filter->Lock());
        return hr;
    }

    // Helper: check partial media type filter (if any)
    auto matchesPartial = [&](const AM_MEDIA_TYPE& cand) -> bool {
        if (!pmt) return true;
        if (!IsEqualGUID(pmt->majortype, GUID_NULL) && !IsEqualGUID(pmt->majortype, cand.majortype)) return false;
        if (!IsEqualGUID(pmt->subtype, GUID_NULL) && !IsEqualGUID(pmt->subtype, cand.subtype)) return false;
        if (!IsEqualGUID(pmt->formattype, GUID_NULL) && !IsEqualGUID(pmt->formattype, cand.formattype)) return false;
        return true;
    };

    // 2. Try preferred format first (set via IAMStreamConfig::SetFormat)
    if (m_hasPreferredMt && matchesPartial(m_preferredMt)) {
        ParsedFormat parsed;
        if (ParseAndValidateMediaType(&m_preferredMt, &parsed)) {
            if (SUCCEEDED(TryConnectWithTypeLocked(pReceivePin, m_preferredMt, parsed))) {
                LeaveCriticalSection(m_filter->Lock());
                return S_OK;
            }
        }
    }

    // 3. Fall back across all 6 capability specs
    for (int i = 0; i < kCapsCount; ++i) {
        AM_MEDIA_TYPE cand;
        if (FAILED(BuildMediaTypeForSpec(kCaps[i], true, kDefaultFrameTime, &cand))) continue;
        bool ok = false;
        if (matchesPartial(cand)) {
            ParsedFormat parsed;
            if (ParseAndValidateMediaType(&cand, &parsed)) {
                ok = SUCCEEDED(TryConnectWithTypeLocked(pReceivePin, cand, parsed));
            }
        }
        FreeMediaTypeContents(cand);
        if (ok) {
            LeaveCriticalSection(m_filter->Lock());
            return S_OK;
        }
    }

    LeaveCriticalSection(m_filter->Lock());
    return VFW_E_NO_ACCEPTABLE_TYPES;
}

STDMETHODIMP CLunaSyncPin::ReceiveConnection(IPin*, const AM_MEDIA_TYPE*) {
    return E_UNEXPECTED;
}

STDMETHODIMP CLunaSyncPin::Disconnect() {
    EnterCriticalSection(m_filter->Lock());
    if (m_filter->StateLocked() != State_Stopped) {
        LeaveCriticalSection(m_filter->Lock());
        return VFW_E_NOT_STOPPED;
    }
    if (!m_connected) {
        LeaveCriticalSection(m_filter->Lock());
        return S_FALSE;
    }
    if (m_alloc) { m_alloc->Release(); m_alloc = NULL; }
    if (m_memInput) { m_memInput->Release(); m_memInput = NULL; }
    m_connected->Release();
    m_connected = NULL;
    if (m_hasConnectedMt) {
        FreeMediaTypeContents(m_connectedMt);
        m_hasConnectedMt = false;
    }
    LeaveCriticalSection(m_filter->Lock());
    return S_OK;
}

STDMETHODIMP CLunaSyncPin::ConnectedTo(IPin** pPin) {
    if (!pPin) return E_POINTER;
    EnterCriticalSection(m_filter->Lock());
    *pPin = m_connected;
    if (m_connected) m_connected->AddRef();
    HRESULT hr = m_connected ? S_OK : VFW_E_NOT_CONNECTED;
    LeaveCriticalSection(m_filter->Lock());
    return hr;
}

STDMETHODIMP CLunaSyncPin::ConnectionMediaType(AM_MEDIA_TYPE* pmt) {
    if (!pmt) return E_POINTER;
    EnterCriticalSection(m_filter->Lock());
    if (!m_connected || !m_hasConnectedMt) {
        ZeroMemory(pmt, sizeof(*pmt));
        LeaveCriticalSection(m_filter->Lock());
        return VFW_E_NOT_CONNECTED;
    }
    HRESULT hr = CopyMediaTypeDeep(pmt, &m_connectedMt);
    LeaveCriticalSection(m_filter->Lock());
    return hr;
}

STDMETHODIMP CLunaSyncPin::QueryPinInfo(PIN_INFO* pInfo) {
    if (!pInfo) return E_POINTER;
    pInfo->pFilter = static_cast<IBaseFilter*>(m_filter);
    pInfo->pFilter->AddRef();
    pInfo->dir = PINDIR_OUTPUT;
    wcsncpy_s(pInfo->achName, MAX_PIN_NAME, kPinName, _TRUNCATE);
    return S_OK;
}

STDMETHODIMP CLunaSyncPin::QueryDirection(PIN_DIRECTION* pPinDir) {
    if (!pPinDir) return E_POINTER;
    *pPinDir = PINDIR_OUTPUT;
    return S_OK;
}

STDMETHODIMP CLunaSyncPin::QueryId(LPWSTR* Id) {
    if (!Id) return E_POINTER;
    size_t bytes = (wcslen(kPinName) + 1) * sizeof(wchar_t);
    *Id = (LPWSTR)CoTaskMemAlloc(bytes);
    if (!*Id) return E_OUTOFMEMORY;
    memcpy(*Id, kPinName, bytes);
    return S_OK;
}

STDMETHODIMP CLunaSyncPin::QueryAccept(const AM_MEDIA_TYPE* pmt) {
    return ParseAndValidateMediaType(pmt, NULL) ? S_OK : S_FALSE;
}

STDMETHODIMP CLunaSyncPin::EnumMediaTypes(IEnumMediaTypes** ppEnum) {
    if (!ppEnum) return E_POINTER;
    EnterCriticalSection(m_filter->Lock());
    int pref = m_preferredIdx;
    LeaveCriticalSection(m_filter->Lock());
    *ppEnum = new CLunaSyncEnumMediaTypes(pref);
    return S_OK;
}

STDMETHODIMP CLunaSyncPin::QueryInternalConnections(IPin**, ULONG*) { return E_NOTIMPL; }
STDMETHODIMP CLunaSyncPin::EndOfStream() { return E_UNEXPECTED; }
STDMETHODIMP CLunaSyncPin::BeginFlush() { return E_UNEXPECTED; }
STDMETHODIMP CLunaSyncPin::EndFlush() { return E_UNEXPECTED; }
STDMETHODIMP CLunaSyncPin::NewSegment(REFERENCE_TIME, REFERENCE_TIME, double) { return S_OK; }

// IAMStreamConfig
STDMETHODIMP CLunaSyncPin::SetFormat(AM_MEDIA_TYPE* pmt) {
    if (!pmt) return E_POINTER;
    ParsedFormat parsed;
    if (!ParseAndValidateMediaType(pmt, &parsed)) return VFW_E_INVALIDMEDIATYPE;

    EnterCriticalSection(m_filter->Lock());
    if (m_filter->StateLocked() != State_Stopped) {
        LeaveCriticalSection(m_filter->Lock());
        return VFW_E_NOT_STOPPED;
    }
    if (m_hasPreferredMt) {
        FreeMediaTypeContents(m_preferredMt);
        m_hasPreferredMt = false;
    }
    HRESULT hr = CopyMediaTypeDeep(&m_preferredMt, pmt);
    if (SUCCEEDED(hr)) {
        m_hasPreferredMt = true;
        m_activeFmt = parsed;
        for (int i = 0; i < kCapsCount; ++i) {
            if (kCaps[i].width == parsed.width && kCaps[i].height == parsed.height && kCaps[i].fmt == parsed.fmt) {
                m_preferredIdx = i;
                break;
            }
        }
    }
    LeaveCriticalSection(m_filter->Lock());
    return hr;
}

STDMETHODIMP CLunaSyncPin::GetFormat(AM_MEDIA_TYPE** ppmt) {
    if (!ppmt) return E_POINTER;
    EnterCriticalSection(m_filter->Lock());
    const AM_MEDIA_TYPE* src = m_hasConnectedMt ? &m_connectedMt : (m_hasPreferredMt ? &m_preferredMt : NULL);
    AM_MEDIA_TYPE* out = (AM_MEDIA_TYPE*)CoTaskMemAlloc(sizeof(AM_MEDIA_TYPE));
    if (!out) {
        LeaveCriticalSection(m_filter->Lock());
        return E_OUTOFMEMORY;
    }
    HRESULT hr = src
        ? CopyMediaTypeDeep(out, src)
        : BuildMediaTypeForSpec(kCaps[0], true, kDefaultFrameTime, out);
    LeaveCriticalSection(m_filter->Lock());
    if (FAILED(hr)) {
        CoTaskMemFree(out);
        *ppmt = NULL;
        return hr;
    }
    *ppmt = out;
    return S_OK;
}

STDMETHODIMP CLunaSyncPin::GetNumberOfCapabilities(int* piCount, int* piSize) {
    if (!piCount || !piSize) return E_POINTER;
    *piCount = kCapsCount;
    *piSize = (int)sizeof(VIDEO_STREAM_CONFIG_CAPS);
    return S_OK;
}

STDMETHODIMP CLunaSyncPin::GetStreamCaps(int iIndex, AM_MEDIA_TYPE** ppmt, BYTE* pSCC) {
    if (!ppmt) return E_POINTER;
    if (iIndex < 0 || iIndex >= kCapsCount) return S_FALSE;

    AM_MEDIA_TYPE* out = (AM_MEDIA_TYPE*)CoTaskMemAlloc(sizeof(AM_MEDIA_TYPE));
    if (!out) return E_OUTOFMEMORY;

    HRESULT hr = BuildMediaTypeForSpec(kCaps[iIndex], true, kDefaultFrameTime, out);
    if (FAILED(hr)) {
        CoTaskMemFree(out);
        *ppmt = NULL;
        return hr;
    }
    if (pSCC) {
        FillStreamConfigCaps(kCaps[iIndex], (VIDEO_STREAM_CONFIG_CAPS*)pSCC);
    }
    *ppmt = out;
    return S_OK;
}

// IKsPropertySet
STDMETHODIMP CLunaSyncPin::Set(REFGUID, DWORD, LPVOID, DWORD, LPVOID, DWORD) {
    return E_NOTIMPL;
}

STDMETHODIMP CLunaSyncPin::Get(
    REFGUID guidPropSet, DWORD dwPropID,
    LPVOID, DWORD,
    LPVOID pPropData, DWORD cbPropData, DWORD* pcbReturned)
{
    if (!IsEqualGUID(guidPropSet, AMPROPSETID_Pin)) return E_PROP_SET_UNSUPPORTED;
    if (dwPropID != AMPROPERTY_PIN_CATEGORY) return E_PROP_ID_UNSUPPORTED;
    if (!pcbReturned) return E_POINTER;
    *pcbReturned = sizeof(GUID);
    if (!pPropData) return S_OK;
    if (cbPropData < sizeof(GUID)) return E_UNEXPECTED;
    *(GUID*)pPropData = PIN_CATEGORY_CAPTURE;
    return S_OK;
}

STDMETHODIMP CLunaSyncPin::QuerySupported(REFGUID guidPropSet, DWORD dwPropID, DWORD* pTypeSupport) {
    if (!pTypeSupport) return E_POINTER;
    if (!IsEqualGUID(guidPropSet, AMPROPSETID_Pin)) return E_PROP_SET_UNSUPPORTED;
    if (dwPropID != AMPROPERTY_PIN_CATEGORY) return E_PROP_ID_UNSUPPORTED;
    *pTypeSupport = KSPROPERTY_SUPPORT_GET;
    return S_OK;
}

// Streaming thread management
HRESULT CLunaSyncPin::ActivateLocked() {
    if (m_hThread) return S_OK;
    if (!m_alloc || !m_memInput) return S_OK;

    HRESULT hr = m_alloc->Commit();
    if (FAILED(hr)) return hr;

    m_hStopEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
    if (!m_hStopEvent) {
        m_alloc->Decommit();
        return E_OUTOFMEMORY;
    }

    m_hThread = CreateThread(NULL, 0, &CLunaSyncPin::StreamThreadProc, this, 0, NULL);
    if (!m_hThread) {
        CloseHandle(m_hStopEvent);
        m_hStopEvent = NULL;
        m_alloc->Decommit();
        return E_FAIL;
    }
    return S_OK;
}

void CLunaSyncPin::PrepareDeactivateLocked(HANDLE* outThread, HANDLE* outStopEvent, IMemAllocator** outAlloc) {
    *outThread = m_hThread;
    *outStopEvent = m_hStopEvent;
    *outAlloc = m_alloc;
    if (*outAlloc) (*outAlloc)->AddRef();
    m_hThread = NULL;
    m_hStopEvent = NULL;
}

void CLunaSyncPin::FinishDeactivateUnlocked(HANDLE hThread, HANDLE hStopEvent, IMemAllocator* pAlloc) {
    if (hStopEvent) SetEvent(hStopEvent);
    if (pAlloc) {
        pAlloc->Decommit();
        pAlloc->Release();
    }
    if (hThread) {
        WaitForSingleObject(hThread, 5000);
        CloseHandle(hThread);
    }
    if (hStopEvent) CloseHandle(hStopEvent);
}

DWORD WINAPI CLunaSyncPin::StreamThreadProc(LPVOID param) {
    CLunaSyncPin* self = (CLunaSyncPin*)param;
    self->StreamLoop();
    return 0;
}

void CLunaSyncPin::StreamLoop() {
    RingReader ring;
    std::vector<unsigned char> ringFrame;
    std::vector<unsigned char> nv12Work;

    // Snapshot connection parameters once under lock
    EnterCriticalSection(m_filter->Lock());
    IMemAllocator* alloc = m_alloc;
    IMemInputPin* memInput = m_memInput;
    ParsedFormat fmt = m_activeFmt;
    HANDLE stopEv = m_hStopEvent;
    if (alloc) alloc->AddRef();
    if (memInput) memInput->AddRef();
    LeaveCriticalSection(m_filter->Lock());

    if (!alloc || !memInput || !stopEv) {
        if (alloc) alloc->Release();
        if (memInput) memInput->Release();
        return;
    }

    const size_t dstNv12Bytes = (size_t)fmt.width * (size_t)fmt.height * 3u / 2u;
    nv12Work.resize(dstNv12Bytes);
    const DWORD framePeriodMs = (DWORD)((fmt.avgTimePerFrame + 5000LL) / 10000LL);
    const DWORD periodMs = framePeriodMs > 5 ? framePeriodMs : 33;

    REFERENCE_TIME rtNext = 0;
    DWORD nextTick = timeGetTime();
    bool first = true;

    while (WaitForSingleObject(stopEv, 0) != WAIT_OBJECT_0) {
        IMediaSample* pSample = NULL;
        HRESULT hr = alloc->GetBuffer(&pSample, NULL, NULL, 0);
        if (FAILED(hr) || !pSample) {
            break;
        }
        if (WaitForSingleObject(stopEv, 0) == WAIT_OBJECT_0) {
            pSample->Release();
            break;
        }

        BYTE* pData = NULL;
        long maxLen = pSample->GetSize();
        if (SUCCEEDED(pSample->GetPointer(&pData)) && pData != NULL && maxLen >= (long)fmt.sampleBytes) {
            int rw = 0, rh = 0, rStride = 0;
            int64_t tsMs = 0;
            bool gotLive = ring.ReadLatest(ringFrame, rw, rh, rStride, tsMs);
            if (gotLive) {
                int64_t nowMs = (int64_t)GetTickCount64();
                if (tsMs <= 0 || (nowMs - tsMs) > kStaleTimeoutMs) {
                    gotLive = false;
                }
            }

            if (gotLive) {
                ScaleNv12Nearest(ringFrame.data(), rw, rh, rStride, nv12Work.data(), fmt.width, fmt.height);
            } else {
                FillStandbyNv12(nv12Work.data(), fmt.width, fmt.height);
            }

            if (fmt.fmt == FMT_NV12) {
                memcpy(pData, nv12Work.data(), fmt.sampleBytes);
            } else if (fmt.fmt == FMT_YUY2) {
                ConvertNv12ToYuy2(nv12Work.data(), fmt.width, fmt.height, pData);
            } else {
                ConvertNv12ToRgb32(nv12Work.data(), fmt.width, fmt.height, fmt.bottomUp, pData);
            }

            pSample->SetActualDataLength((long)fmt.sampleBytes);
            REFERENCE_TIME rtStart = rtNext;
            REFERENCE_TIME rtStop = rtStart + fmt.avgTimePerFrame;
            rtNext = rtStop;
            pSample->SetTime(&rtStart, &rtStop);
            pSample->SetSyncPoint(TRUE);
            pSample->SetPreroll(FALSE);
            pSample->SetDiscontinuity(first ? TRUE : FALSE);
            first = false;

            hr = memInput->Receive(pSample);
            pSample->Release();
            if (FAILED(hr)) {
                break;
            }
        } else {
            pSample->Release();
        }

        nextTick += periodMs;
        DWORD now = timeGetTime();
        int wait = (int)(nextTick - now);
        if (wait > 0 && wait < 500) {
            if (WaitForSingleObject(stopEv, (DWORD)wait) == WAIT_OBJECT_0) break;
        } else if (wait < -500) {
            nextTick = now;
        }
    }

    memInput->Release();
    alloc->Release();
}

// ---------------------------------------------------------------------------
// COM Class Factory & DLL exports
// ---------------------------------------------------------------------------
class CLunaSyncClassFactory : public IClassFactory {
public:
    CLunaSyncClassFactory() : m_ref(1) { InterlockedIncrement(&g_dllRefCount); }
    ~CLunaSyncClassFactory() { InterlockedDecrement(&g_dllRefCount); }

    STDMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == IID_IUnknown || riid == IID_IClassFactory) {
            *ppv = static_cast<IClassFactory*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = NULL;
        return E_NOINTERFACE;
    }
    STDMETHODIMP_(ULONG) AddRef() override { return (ULONG)InterlockedIncrement(&m_ref); }
    STDMETHODIMP_(ULONG) Release() override {
        ULONG n = (ULONG)InterlockedDecrement(&m_ref);
        if (n == 0) delete this;
        return n;
    }

    STDMETHODIMP CreateInstance(IUnknown* pUnkOuter, REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        *ppv = NULL;
        if (pUnkOuter) return CLASS_E_NOAGGREGATION;
        CLunaSyncFilter* filter = new CLunaSyncFilter();
        HRESULT hr = filter->QueryInterface(riid, ppv);
        filter->Release();
        return hr;
    }

    STDMETHODIMP LockServer(BOOL fLock) override {
        if (fLock) InterlockedIncrement(&g_dllRefCount);
        else InterlockedDecrement(&g_dllRefCount);
        return S_OK;
    }

private:
    volatile LONG m_ref;
};

// Build DirectShow FilterData REG_BINARY (matches IFilterMapper2 v2 format)
static std::vector<BYTE> BuildFilterDataBlob() {
    // Header (16) + Pin (24) + 3 MediaTypes (48) + 5 GUIDs (80) = 168 bytes
    std::vector<BYTE> buf(168, 0);
    auto put32 = [&](size_t off, uint32_t v) { memcpy(buf.data() + off, &v, 4); };
    auto putGuid = [&](size_t off, const GUID& g) { memcpy(buf.data() + off, &g, 16); };

    // Filter header
    put32(0, 2);           // dwVersion = 2
    put32(4, 0x00200000);  // dwMerit = MERIT_DO_NOT_USE
    put32(8, 1);           // cPins = 1
    put32(12, 0);          // reserved

    // Pin 0 ("0pi3")
    buf[16] = '0'; buf[17] = 'p'; buf[18] = 'i'; buf[19] = '3';
    put32(20, 0x08);       // REG_PINFLAG_B_OUTPUT
    put32(24, 0);          // cInstances
    put32(28, 3);          // nMediaTypes = 3 (NV12, YUY2, RGB32)
    put32(32, 0);          // nMediums
    put32(36, 88);         // clsPinCategory offset -> PIN_CATEGORY_CAPTURE

    // MediaType 0: NV12 ("0ty3")
    buf[40] = '0'; buf[41] = 't'; buf[42] = 'y'; buf[43] = '3';
    put32(44, 0);
    put32(48, 104);        // MEDIATYPE_Video
    put32(52, 120);        // MEDIASUBTYPE_NV12

    // MediaType 1: YUY2 ("0ty3")
    buf[56] = '0'; buf[57] = 't'; buf[58] = 'y'; buf[59] = '3';
    put32(60, 0);
    put32(64, 104);        // MEDIATYPE_Video
    put32(68, 136);        // MEDIASUBTYPE_YUY2

    // MediaType 2: RGB32 ("0ty3")
    buf[72] = '0'; buf[73] = 't'; buf[74] = 'y'; buf[75] = '3';
    put32(76, 0);
    put32(80, 104);        // MEDIATYPE_Video
    put32(84, 152);        // MEDIASUBTYPE_RGB32

    // GUID table
    putGuid(88,  PIN_CATEGORY_CAPTURE);
    putGuid(104, MEDIATYPE_Video);
    putGuid(120, kSubtypeNV12);
    putGuid(136, kSubtypeYUY2);
    putGuid(152, kSubtypeRGB32);
    return buf;
}

static LONG WriteRegStr(HKEY root, const wchar_t* subKey, const wchar_t* name, const wchar_t* val) {
    HKEY hKey = NULL;
    LONG rc = RegCreateKeyExW(root, subKey, 0, NULL, 0, KEY_WRITE, NULL, &hKey, NULL);
    if (rc != ERROR_SUCCESS) return rc;
    rc = RegSetValueExW(hKey, name, 0, REG_SZ, (const BYTE*)val, (DWORD)((wcslen(val) + 1) * sizeof(wchar_t)));
    RegCloseKey(hKey);
    return rc;
}

STDAPI DllGetClassObject(REFCLSID rclsid, REFIID riid, LPVOID* ppv) {
    if (!ppv) return E_POINTER;
    *ppv = NULL;
    if (!IsEqualCLSID(rclsid, CLSID_LunaSyncVirtualCam)) return CLASS_E_CLASSNOTAVAILABLE;
    CLunaSyncClassFactory* factory = new CLunaSyncClassFactory();
    HRESULT hr = factory->QueryInterface(riid, ppv);
    factory->Release();
    return hr;
}

STDAPI DllCanUnloadNow() {
    return (g_dllRefCount == 0) ? S_OK : S_FALSE;
}

STDAPI DllRegisterServer() {
    wchar_t dllPath[MAX_PATH] = {};
    if (GetModuleFileNameW(g_hModule, dllPath, MAX_PATH) == 0) return E_FAIL;

    wchar_t clsidKey[256];
    swprintf_s(clsidKey, L"Software\\Classes\\CLSID\\%s", kFilterClsidStr);
    if (WriteRegStr(HKEY_CURRENT_USER, clsidKey, NULL, kFilterFriendlyName) != ERROR_SUCCESS) return E_FAIL;

    wchar_t inprocKey[256];
    swprintf_s(inprocKey, L"Software\\Classes\\CLSID\\%s\\InprocServer32", kFilterClsidStr);
    if (WriteRegStr(HKEY_CURRENT_USER, inprocKey, NULL, dllPath) != ERROR_SUCCESS) return E_FAIL;
    if (WriteRegStr(HKEY_CURRENT_USER, inprocKey, L"ThreadingModel", L"Both") != ERROR_SUCCESS) return E_FAIL;

    wchar_t instKey[256];
    swprintf_s(instKey, L"Software\\Classes\\CLSID\\%s\\Instance\\%s", kVideoInputCatStr, kFilterClsidStr);
    HKEY hInst = NULL;
    if (RegCreateKeyExW(HKEY_CURRENT_USER, instKey, 0, NULL, 0, KEY_WRITE, NULL, &hInst, NULL) != ERROR_SUCCESS) {
        return E_FAIL;
    }
    RegSetValueExW(hInst, L"CLSID", 0, REG_SZ, (const BYTE*)kFilterClsidStr,
                   (DWORD)((wcslen(kFilterClsidStr) + 1) * sizeof(wchar_t)));
    RegSetValueExW(hInst, L"FriendlyName", 0, REG_SZ, (const BYTE*)kFilterFriendlyName,
                   (DWORD)((wcslen(kFilterFriendlyName) + 1) * sizeof(wchar_t)));
    DWORD merit = 0x00200000;
    RegSetValueExW(hInst, L"Merit", 0, REG_DWORD, (const BYTE*)&merit, sizeof(merit));
    std::vector<BYTE> fd = BuildFilterDataBlob();
    RegSetValueExW(hInst, L"FilterData", 0, REG_BINARY, fd.data(), (DWORD)fd.size());
    RegCloseKey(hInst);
    return S_OK;
}

STDAPI DllUnregisterServer() {
    wchar_t instKey[256];
    swprintf_s(instKey, L"Software\\Classes\\CLSID\\%s\\Instance\\%s", kVideoInputCatStr, kFilterClsidStr);
    RegDeleteTreeW(HKEY_CURRENT_USER, instKey);

    wchar_t clsidKey[256];
    swprintf_s(clsidKey, L"Software\\Classes\\CLSID\\%s", kFilterClsidStr);
    RegDeleteTreeW(HKEY_CURRENT_USER, clsidKey);
    return S_OK;
}

BOOL APIENTRY DllMain(HMODULE hModule, DWORD ulReason, LPVOID) {
    if (ulReason == DLL_PROCESS_ATTACH) {
        g_hModule = hModule;
        DisableThreadLibraryCalls(hModule);
    }
    return TRUE;
}
