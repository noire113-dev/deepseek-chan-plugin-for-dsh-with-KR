//! Lower process scheduling priority to BELOW_NORMAL (Windows) / nice +10 (Unix)
//! to match `plugin/mutter-worker.js` (`os.setPriority(PRIORITY_BELOW_NORMAL)`).

/// Best-effort attempt to lower the current process priority so background CPU
/// inference never starves the host UI. Returns `true` if the OS call succeeded.
pub fn lower_process_priority() -> bool {
    lower_process_priority_impl()
}

#[cfg(windows)]
fn lower_process_priority_impl() -> bool {
    // Win32 constant: BELOW_NORMAL_PRIORITY_CLASS = 0x00004000
    const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut std::ffi::c_void;
        fn SetPriorityClass(h_process: *mut std::ffi::c_void, dw_priority_class: u32) -> i32;
    }

    // SAFETY: `GetCurrentProcess` returns a pseudo-handle that never needs closing;
    // `SetPriorityClass` is thread-safe and returns non-zero on success.
    unsafe {
        let handle = GetCurrentProcess();
        SetPriorityClass(handle, BELOW_NORMAL_PRIORITY_CLASS) != 0
    }
}

#[cfg(unix)]
fn lower_process_priority_impl() -> bool {
    // Matches libuv/Node.js `PRIORITY_BELOW_NORMAL` (nice value 10).
    const PRIORITY_BELOW_NORMAL_NICE: libc::c_int = 10;

    // SAFETY: `setpriority(PRIO_PROCESS, 0, 10)` lowers priority of the calling process.
    unsafe { libc::setpriority(libc::PRIO_PROCESS, 0, PRIORITY_BELOW_NORMAL_NICE) == 0 }
}

#[cfg(not(any(windows, unix)))]
fn lower_process_priority_impl() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lowering_priority_succeeds_without_panicking() {
        let ok = lower_process_priority();
        #[cfg(any(windows, unix))]
        assert!(ok, "lowering process priority should succeed for current process");
    }
}
