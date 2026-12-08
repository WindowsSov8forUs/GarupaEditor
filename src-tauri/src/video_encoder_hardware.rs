//! The machine's names behind a recording's encoder, for the log: the CPU (where a software encoder runs), the
//! graphics adapters (a hardware encoder is part of one), and the H.264 encoders the system offers.

#[derive(serde::Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct VideoEncoderHardware {
    pub cpu: Option<String>,
    pub adapters: Vec<Adapter>,
    pub h264_encoders: Vec<H264Encoder>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Adapter {
    pub name: String,
    /// The PCI vendor id in hex (e.g. "10DE"), as a hardware encoder's vendor attribute writes it ("VEN_10DE").
    pub vendor_id: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct H264Encoder {
    pub name: String,
    pub hardware: bool,
    /// The hardware vendor as the system names it (e.g. "VEN_10DE"); hardware encoders only.
    pub vendor: Option<String>,
}

#[tauri::command]
pub async fn video_encoder_hardware() -> VideoEncoderHardware {
    tauri::async_runtime::spawn_blocking(read).await.unwrap_or_default()
}

#[cfg(not(windows))]
fn read() -> VideoEncoderHardware {
    VideoEncoderHardware::default()
}

#[cfg(windows)]
fn read() -> VideoEncoderHardware {
    VideoEncoderHardware { cpu: names::cpu(), adapters: names::adapters(), h264_encoders: names::h264_encoders() }
}

#[cfg(windows)]
mod names {
    use super::{Adapter, H264Encoder};
    use windows::core::{w, GUID, PWSTR};
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1, DXGI_ADAPTER_FLAG_SOFTWARE};
    use windows::Win32::Media::MediaFoundation::{
        IMFActivate, MFMediaType_Video, MFShutdown, MFStartup, MFTEnumEx, MFVideoFormat_H264, MFSTARTUP_LITE,
        MFT_CATEGORY_VIDEO_ENCODER, MFT_ENUM_FLAG, MFT_ENUM_FLAG_HARDWARE, MFT_ENUM_FLAG_SORTANDFILTER,
        MFT_ENUM_FLAG_SYNCMFT, MFT_ENUM_HARDWARE_VENDOR_ID_Attribute, MFT_FRIENDLY_NAME_Attribute,
        MFT_REGISTER_TYPE_INFO, MF_API_VERSION, MF_SDK_VERSION,
    };
    use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_MULTITHREADED};
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};

    fn wide(buffer: &[u16]) -> String {
        let end = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
        String::from_utf16_lossy(&buffer[..end]).trim().to_string()
    }

    pub fn cpu() -> Option<String> {
        let mut buffer = [0u16; 256];
        let mut size = (buffer.len() * 2) as u32;
        let status = unsafe {
            RegGetValueW(HKEY_LOCAL_MACHINE, w!("HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0"),
                w!("ProcessorNameString"), RRF_RT_REG_SZ, None, Some(buffer.as_mut_ptr().cast()), Some(&mut size))
        };
        status.is_ok().then(|| wide(&buffer)).filter(|name| !name.is_empty())
    }

    pub fn adapters() -> Vec<Adapter> {
        let Ok(factory) = (unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }) else { return Vec::new() };
        let mut names = Vec::new();
        for index in 0u32.. {
            let Ok(adapter) = (unsafe { factory.EnumAdapters1(index) }) else { break };
            let Ok(desc) = (unsafe { adapter.GetDesc1() }) else { continue };
            if desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0 { continue; }
            names.push(Adapter { name: wide(&desc.Description), vendor_id: format!("{:04X}", desc.VendorId) });
        }
        names
    }

    pub fn h264_encoders() -> Vec<H264Encoder> {
        let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        let started = unsafe { MFStartup((MF_SDK_VERSION << 16) | MF_API_VERSION, MFSTARTUP_LITE) }.is_ok();
        let mut encoders = enumerate(MFT_ENUM_FLAG_HARDWARE, true);
        encoders.extend(enumerate(MFT_ENUM_FLAG_SYNCMFT, false));
        if started { let _ = unsafe { MFShutdown() }; }
        if com.is_ok() { unsafe { CoUninitialize() }; }
        encoders
    }

    fn enumerate(flags: MFT_ENUM_FLAG, hardware: bool) -> Vec<H264Encoder> {
        let output = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_H264 };
        let mut list: *mut Option<IMFActivate> = std::ptr::null_mut();
        let mut count = 0u32;
        let listed = unsafe {
            MFTEnumEx(MFT_CATEGORY_VIDEO_ENCODER, flags | MFT_ENUM_FLAG_SORTANDFILTER, None, Some(&output), &mut list, &mut count)
        };
        if listed.is_err() || list.is_null() { return Vec::new(); }
        let slots = unsafe { std::slice::from_raw_parts_mut(list, count as usize) };
        let encoders = slots.iter_mut().filter_map(Option::take).map(|activate| H264Encoder {
            name: string(&activate, &MFT_FRIENDLY_NAME_Attribute).unwrap_or_default(),
            hardware,
            vendor: if hardware { string(&activate, &MFT_ENUM_HARDWARE_VENDOR_ID_Attribute) } else { None },
        }).collect();
        unsafe { CoTaskMemFree(Some(list as *const _)) };
        encoders
    }

    fn string(activate: &IMFActivate, key: &GUID) -> Option<String> {
        let mut value = PWSTR::null();
        let mut length = 0u32;
        unsafe { activate.GetAllocatedString(key, &mut value, &mut length) }.ok()?;
        let text = unsafe { value.to_string() }.ok();
        unsafe { CoTaskMemFree(Some(value.0 as *const _)) };
        text
    }
}
