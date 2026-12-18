#pragma once
#include <stdint.h>

// Shared-memory NV12 frame ring layout ('LBR1').
// Matches references/LunaBridge/src/LunaBridge.Core/Video/FrameRing.cs (Apache-2.0)
// and electron/live/lunaLiveProtocol.ts.

static const wchar_t* const kLunaSyncRingName = L"LunaSyncFrames";
static const int32_t kLunaSyncRingMagic = 0x3142524C; // 'LBR1'
static const int32_t kLunaSyncRingVersion = 1;
static const int32_t kLunaSyncRingHeaderBytes = 4096;
static const int32_t kLunaSyncRingSlots = 4;

// Pre-allocate mapping for 1920x1080 NV12 x 4 slots so switching 720p <-> 1080p
// works seamlessly even while a DirectShow client holds the mapping open.
static const int32_t kLunaSyncMaxWidth = 1920;
static const int32_t kLunaSyncMaxHeight = 1080;
static const size_t kLunaSyncMaxFrameBytes =
    (size_t)kLunaSyncMaxWidth * (size_t)kLunaSyncMaxHeight * 3u / 2u;
static const size_t kLunaSyncMappingBytes =
    (size_t)kLunaSyncRingHeaderBytes + kLunaSyncMaxFrameBytes * (size_t)kLunaSyncRingSlots;

#pragma pack(push, 1)
struct LunaSyncRingHeader {
    int32_t magic;       // 0:  0x3142524C ('LBR1')
    int32_t version;     // 4:  1
    int32_t width;       // 8:  1280 or 1920
    int32_t height;      // 12: 720 or 1080
    int32_t stride;      // 16: width
    int32_t frameBytes;  // 20: stride * height * 3 / 2
    int32_t slots;       // 24: 4
    int32_t reserved;    // 28: 0
    int64_t writeSeq;    // 32: monotonic, incremented after slot write completes
    int64_t timestampMs; // 40: GetTickCount64()
    int64_t frameIndex;  // 48: frame counter
};
#pragma pack(pop)

static_assert(sizeof(LunaSyncRingHeader) == 56, "LunaSyncRingHeader must be 56 bytes");
