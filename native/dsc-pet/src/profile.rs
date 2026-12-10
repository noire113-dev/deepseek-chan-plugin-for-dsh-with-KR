use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};

pub const PROFILE_LIMIT: usize = 10;

/// Holds the chosen WebView user-data directory and keeps its exclusive lock file open
/// for the entire lifetime of the process so concurrent `dsc-pet-native` instances pick
/// separate slots cleanly (matching `pet/profile.cjs`).
pub struct ProfileLock {
    pub dir: PathBuf,
    _lock_file: Option<File>,
}

pub fn default_profile_base() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            if !local_app_data.trim().is_empty() {
                return PathBuf::from(local_app_data)
                    .join("deepseek-harness-kr")
                    .join("pet-webview2");
            }
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            if !home.trim().is_empty() {
                return PathBuf::from(home)
                    .join("Library")
                    .join("Application Support")
                    .join("deepseek-harness-kr")
                    .join("pet-webview");
            }
        }
    }
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        if !home.trim().is_empty() {
            return PathBuf::from(home)
                .join(".cache")
                .join("deepseek-harness-kr")
                .join("pet-webview");
        }
    }
    std::env::temp_dir().join("dsc-pet-native-profile")
}

fn candidate_dir(base: &Path, index: usize) -> PathBuf {
    if index <= 1 {
        base.to_path_buf()
    } else {
        let mut s = base.as_os_str().to_os_string();
        s.push(format!(" {index}"));
        PathBuf::from(s)
    }
}

#[cfg(target_os = "windows")]
fn try_lock_dir(dir: &Path) -> Option<File> {
    use std::os::windows::fs::OpenOptionsExt;
    fs::create_dir_all(dir).ok()?;
    let lock_path = dir.join("dsc-pet-native.lock");
    // share_mode(0) requests exclusive OS file access; any concurrent process immediately fails
    // with ERROR_SHARING_VIOLATION, and the OS automatically releases the lock on exit/crash.
    OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .share_mode(0)
        .open(lock_path)
        .ok()
}

#[cfg(unix)]
fn try_lock_dir(dir: &Path) -> Option<File> {
    use std::os::unix::io::AsRawFd;
    fs::create_dir_all(dir).ok()?;
    let lock_path = dir.join("dsc-pet-native.lock");
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(lock_path)
        .ok()?;
    let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
    if rc == 0 {
        Some(file)
    } else {
        None
    }
}

pub fn acquire_profile_dir(base: &Path, limit: usize) -> ProfileLock {
    let slots = limit.max(1);
    for index in 1..=slots {
        let dir = candidate_dir(base, index);
        if let Some(lock_file) = try_lock_dir(&dir) {
            return ProfileLock {
                dir,
                _lock_file: Some(lock_file),
            };
        }
    }

    // Fallback if all numbered slots are occupied: isolate by PID so WebView2 never collides.
    let mut fallback = base.as_os_str().to_os_string();
    fallback.push(format!("-pid-{}", std::process::id()));
    let fallback_dir = PathBuf::from(fallback);
    let lock_file = try_lock_dir(&fallback_dir);
    ProfileLock {
        dir: fallback_dir,
        _lock_file: lock_file,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_lock_picks_next_slot_when_first_is_held() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().join("pet-webview2");

        let lock1 = acquire_profile_dir(&base, 5);
        assert_eq!(lock1.dir, base);

        let lock2 = acquire_profile_dir(&base, 5);
        assert_eq!(lock2.dir, candidate_dir(&base, 2));

        drop(lock1);
        let lock3 = acquire_profile_dir(&base, 5);
        assert_eq!(lock3.dir, base, "released slot 1 should be reused");
        drop(lock2);
        drop(lock3);
    }
}
