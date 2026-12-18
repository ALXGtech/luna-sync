// dshow_probe.exe
// Mirrors libwebrtc DeviceInfoDS / DirectShow enumeration to verify that
// "LunaSync Virtual Camera" is visible in CLSID_VideoInputDeviceCategory,
// binds cleanly to IBaseFilter, exposes PIN_CATEGORY_CAPTURE, and reports
// all 6 valid IAMStreamConfig capabilities (720p/1080p x NV12/YUY2/RGB32).

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <dshow.h>
#include <stdio.h>
#include <string.h>

#pragma comment(lib, "strmiids.lib")
#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "oleaut32.lib")
#pragma comment(lib, "uuid.lib")

static void FreeMt(AM_MEDIA_TYPE* mt) {
    if (!mt) return;
    if (mt->cbFormat && mt->pbFormat) CoTaskMemFree(mt->pbFormat);
    if (mt->pUnk) mt->pUnk->Release();
    CoTaskMemFree(mt);
}

static const char* SubtypeName(const GUID& g) {
    static const GUID kNV12 = { 0x3231564E, 0x0000, 0x0010, { 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71 } };
    static const GUID kYUY2 = { 0x32595559, 0x0000, 0x0010, { 0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71 } };
    static const GUID kRGB32 = { 0xE436EB7E, 0x524F, 0x11CE, { 0x9F, 0x53, 0x00, 0x20, 0xAF, 0x0B, 0xA7, 0x70 } };
    if (IsEqualGUID(g, kNV12)) return "NV12";
    if (IsEqualGUID(g, kYUY2)) return "YUY2";
    if (IsEqualGUID(g, kRGB32)) return "RGB32";
    return "OTHER";
}

int main() {
    HRESULT hr = CoInitializeEx(NULL, COINIT_MULTITHREADED);
    if (FAILED(hr)) {
        printf("PROBE_FAIL CoInitializeEx hr=0x%08lX\n", (unsigned long)hr);
        return 1;
    }

    ICreateDevEnum* devEnum = NULL;
    hr = CoCreateInstance(CLSID_SystemDeviceEnum, NULL, CLSCTX_INPROC_SERVER,
                          IID_ICreateDevEnum, (void**)&devEnum);
    if (FAILED(hr) || !devEnum) {
        printf("PROBE_FAIL CLSID_SystemDeviceEnum hr=0x%08lX\n", (unsigned long)hr);
        CoUninitialize();
        return 2;
    }

    IEnumMoniker* enumMon = NULL;
    hr = devEnum->CreateClassEnumerator(CLSID_VideoInputDeviceCategory, &enumMon, 0);
    if (hr != S_OK || !enumMon) {
        printf("PROBE_FAIL CreateClassEnumerator hr=0x%08lX\n", (unsigned long)hr);
        devEnum->Release();
        CoUninitialize();
        return 3;
    }

    bool foundLuna = false;
    bool pinCaptureOk = false;
    int validCaps = 0;

    IMoniker* mon = NULL;
    int devIdx = 0;
    while (enumMon->Next(1, &mon, NULL) == S_OK) {
        IPropertyBag* bag = NULL;
        wchar_t friendly[256] = L"(unknown)";
        if (SUCCEEDED(mon->BindToStorage(NULL, NULL, IID_IPropertyBag, (void**)&bag)) && bag) {
            VARIANT v;
            VariantInit(&v);
            if (SUCCEEDED(bag->Read(L"FriendlyName", &v, NULL)) && v.vt == VT_BSTR && v.bstrVal) {
                wcsncpy_s(friendly, 256, v.bstrVal, _TRUNCATE);
            }
            VariantClear(&v);
            bag->Release();
        }
        printf("DEVICE[%d]: %ls\n", devIdx++, friendly);

        if (wcscmp(friendly, L"LunaSync Virtual Camera") == 0) {
            foundLuna = true;
            IBaseFilter* filter = NULL;
            hr = mon->BindToObject(NULL, NULL, IID_IBaseFilter, (void**)&filter);
            if (FAILED(hr) || !filter) {
                printf("PROBE_FAIL BindToObject hr=0x%08lX\n", (unsigned long)hr);
                mon->Release();
                continue;
            }
            printf("  BindToObject: OK\n");

            IAMFilterMiscFlags* misc = NULL;
            if (SUCCEEDED(filter->QueryInterface(IID_IAMFilterMiscFlags, (void**)&misc)) && misc) {
                printf("  MiscFlags: 0x%lX\n", (unsigned long)misc->GetMiscFlags());
                misc->Release();
            }

            IEnumPins* enumPins = NULL;
            if (SUCCEEDED(filter->EnumPins(&enumPins)) && enumPins) {
                IPin* pin = NULL;
                while (enumPins->Next(1, &pin, NULL) == S_OK) {
                    PIN_DIRECTION dir = PINDIR_INPUT;
                    pin->QueryDirection(&dir);
                    if (dir == PINDIR_OUTPUT) {
                        IKsPropertySet* ks = NULL;
                        if (SUCCEEDED(pin->QueryInterface(IID_IKsPropertySet, (void**)&ks)) && ks) {
                            GUID cat = GUID_NULL;
                            DWORD ret = 0;
                            if (SUCCEEDED(ks->Get(AMPROPSETID_Pin, AMPROPERTY_PIN_CATEGORY,
                                                  NULL, 0, &cat, sizeof(cat), &ret)) &&
                                ret == sizeof(GUID) && IsEqualGUID(cat, PIN_CATEGORY_CAPTURE)) {
                                pinCaptureOk = true;
                                printf("  PinCategory: PIN_CATEGORY_CAPTURE OK\n");
                            }
                            ks->Release();
                        }

                        IAMStreamConfig* cfg = NULL;
                        if (SUCCEEDED(pin->QueryInterface(IID_IAMStreamConfig, (void**)&cfg)) && cfg) {
                            int count = 0, sz = 0;
                            if (SUCCEEDED(cfg->GetNumberOfCapabilities(&count, &sz))) {
                                printf("  Capabilities: count=%d size=%d\n", count, sz);
                                for (int k = 0; k < count; ++k) {
                                    AM_MEDIA_TYPE* mt = NULL;
                                    BYTE scc[256] = {};
                                    if (SUCCEEDED(cfg->GetStreamCaps(k, &mt, scc)) && mt &&
                                        mt->formattype == FORMAT_VideoInfo && mt->pbFormat) {
                                        VIDEOINFOHEADER* vih = (VIDEOINFOHEADER*)mt->pbFormat;
                                        printf("    cap[%d]: %ldx%ld %s size=%lu avgTime=%lld\n",
                                               k, vih->bmiHeader.biWidth, vih->bmiHeader.biHeight,
                                               SubtypeName(mt->subtype),
                                               (unsigned long)vih->bmiHeader.biSizeImage,
                                               (long long)vih->AvgTimePerFrame);
                                        if (vih->bmiHeader.biWidth > 0 && vih->bmiHeader.biHeight > 0 &&
                                            vih->bmiHeader.biSizeImage > 0) {
                                            validCaps++;
                                        }
                                    }
                                    FreeMt(mt);
                                }
                            }
                            cfg->Release();
                        }
                    }
                    pin->Release();
                }
                enumPins->Release();
            }
            filter->Release();
        }
        mon->Release();
    }

    enumMon->Release();
    devEnum->Release();
    CoUninitialize();

    if (!foundLuna) {
        printf("PROBE_FAIL LunaSync Virtual Camera not found in VideoInputDeviceCategory\n");
        return 10;
    }
    if (!pinCaptureOk) {
        printf("PROBE_FAIL PIN_CATEGORY_CAPTURE missing\n");
        return 11;
    }
    if (validCaps != 6) {
        printf("PROBE_FAIL expected 6 valid capabilities, got %d\n", validCaps);
        return 12;
    }
    printf("PROBE_OK found=1 pinCapture=1 validCaps=%d\n", validCaps);
    return 0;
}
