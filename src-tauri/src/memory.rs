//! Heap tuning for glibc (Linux). A log session of 50 000 commits is built from many short-lived
//! buffers on many threads. With the default settings glibc raises its mmap threshold after the
//! first large buffer is freed, so later large buffers go into the per-thread arenas and their
//! memory stays with the process after they are freed: switching between large repos kept about
//! 250 MB of free heap for 40 MB of live data. Other platforms (and musl) are unchanged.

/// Large buffers this size and up get their own mapping, which goes back to the OS when freed.
#[cfg(all(target_os = "linux", target_env = "gnu"))]
const MMAP_THRESHOLD: libc::c_int = 256 * 1024;

/// Sets a fixed mmap threshold (that also turns off the dynamic one). Call it at the start of
/// `main`, so that the setting applies to as many allocations as possible. Only this process:
/// the WebKit processes keep their defaults.
pub fn tune_heap() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    // SAFETY: mallopt only changes allocator parameters; it is safe to call at any time.
    unsafe {
        libc::mallopt(libc::M_MMAP_THRESHOLD, MMAP_THRESHOLD);
    }
}

/// Gives free heap pages back to the OS, off the async runtime. Call it after a large block of
/// memory is freed, for example after a log session opens (its build buffers are gone) or closes.
/// A session swap closes one session and opens another: one trim at a time is enough.
pub fn release_free_heap() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        use std::sync::atomic::{AtomicBool, Ordering};
        static QUEUED: AtomicBool = AtomicBool::new(false);
        if QUEUED.swap(true, Ordering::AcqRel) {
            return;
        }
        tauri::async_runtime::spawn_blocking(|| {
            QUEUED.store(false, Ordering::Release);
            // SAFETY: malloc_trim only returns free pages; it is thread-safe.
            unsafe {
                libc::malloc_trim(0);
            }
        });
    }
}
