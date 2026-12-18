// Build with scripts/build-local-delete.ps1. Use the importer's per-item Shell sink.
#include "../../luna-import/desktop/ArchiveNative.cpp"
#include <filesystem>
#include <iostream>
#include <sstream>
#include <iomanip>
namespace fs = std::filesystem;

static bool identity(HANDLE h, std::wostringstream& stamp) {
    FILE_ID_INFO id{};
    if(h==INVALID_HANDLE_VALUE || !GetFileInformationByHandleEx(h,FileIdInfo,&id,sizeof(id)))return false;
    FILE_ID_128 zero{};
    if(!memcmp(&id.FileId,&zero,sizeof(zero)))return false;
    stamp<<std::hex<<id.VolumeSerialNumber<<L'-';
    for(auto byte:id.FileId.Identifier)stamp<<std::setw(2)<<std::setfill(L'0')<<unsigned(byte);
    stamp<<L'-';return true;
}

int wmain(int argc,wchar_t** argv) {
    if(argc!=4)return 1;
    fs::path file(argv[2]);std::wstring mode(argv[1]);std::wostringstream stamp;
    // Keep each ancestor locked against replacement until the process exits.
    fs::path dir=file.root_path();
    if(!file.is_absolute() || !identity(OpenPhysical(dir.c_str(),TRUE,FALSE),stamp))return 1;
    for(auto& part:file.parent_path().relative_path()) {
        dir/=part;
        if(!identity(OpenPhysical(dir.c_str(),TRUE,FALSE),stamp))return 1;
    }
    HANDLE h=OpenPhysical(file.c_str(),FALSE,FALSE);BY_HANDLE_FILE_INFORMATION info{}; FILE_BASIC_INFO basic{};
    if(!identity(h,stamp)||!GetFileInformationByHandle(h,&info)||info.nNumberOfLinks!=1||
       !GetFileInformationByHandleEx(h,FileBasicInfo,&basic,sizeof(basic)))return 1;
    stamp<<basic.CreationTime.QuadPart<<L'-'<<basic.ChangeTime.QuadPart<<L'-'<<basic.LastWriteTime.QuadPart<<L'-'<<info.nFileSizeHigh<<L'-'<<info.nFileSizeLow;
    if(mode==L"review"){std::wcout<<stamp.str();return 0;}
    if(stamp.str()!=argv[3] || (mode!=L"trash" && mode!=L"permanent"))return 1;
#ifdef PERSONAL_DELETE_SIMULATOR
    // This executable never calls Shell or a disposition operation.
    if(mode==L"trash" && file.filename()==L"large.jpg"){std::cout<<"too-large";return 0;}
    if(file.filename()==L"error.jpg")return 1;
    return MoveFileW(file.c_str(),(file.wstring()+L".sim-"+mode).c_str())?0:1;
#else
    if(FAILED(CoInitializeEx(nullptr,COINIT_APARTMENTTHREADED)))return 1;
    HRESULT hr=mode==L"trash"?RecyclePhysical(file.c_str(),h):RemoveConfirmed(file.c_str(),h);
    CoUninitialize();
    if(mode==L"trash" && hr==COPYENGINE_E_RECYCLE_SIZE_TOO_BIG){std::cout<<"too-large";return 0;}
    return hr==S_OK?0:1;
#endif
}
