use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

fn find_program_on_path(names: &[&str]) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        for name in names {
            let candidate = dir.join(name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn find_windows_kit_rc(arch_dir: &str) -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Some(sdk_dir) = env::var_os("WindowsSdkDir") {
        roots.push(PathBuf::from(sdk_dir).join("bin"));
    }
    for pf_var in ["ProgramFiles(x86)", "ProgramFiles"] {
        if let Some(pf) = env::var_os(pf_var) {
            roots.push(PathBuf::from(pf).join("Windows Kits").join("10").join("bin"));
        }
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    for root in roots {
        let Ok(entries) = std::fs::read_dir(&root) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let rc = path.join(arch_dir).join("rc.exe");
            if rc.is_file() {
                candidates.push(rc);
            }
        }
    }
    candidates.sort();
    candidates.pop()
}

fn find_program_from_env(var_name: &str) -> Option<PathBuf> {
    let raw = env::var_os(var_name)?;
    if raw.is_empty() {
        return None;
    }
    let path = PathBuf::from(&raw);
    if path.is_file() {
        return Some(path);
    }
    if let Some(name) = raw.to_str() {
        if let Some(found) = find_program_on_path(&[name]) {
            return Some(found);
        }
    }
    println!(
        "cargo:warning={} was set to {:?}, but no matching executable was found.",
        var_name, raw
    );
    None
}

fn find_zig_in_workspace(manifest_dir: &Path) -> Option<PathBuf> {
    if let Some(zig) = find_program_from_env("ZIG") {
        return Some(zig);
    }
    if let Some(zig) = find_program_on_path(&["zig.exe", "zig"]) {
        return Some(zig);
    }
    let repo_root = manifest_dir.parent()?;
    let tools_dir = repo_root.join("tools");
    let entries = std::fs::read_dir(&tools_dir).ok()?;
    for entry in entries.flatten() {
        let direct = entry.path().join("zig.exe");
        if direct.is_file() {
            return Some(direct);
        }
    }
    None
}

fn gnu_windres_candidates(target_arch: &str) -> &'static [&'static str] {
    match target_arch {
        "x86_64" => &[
            "x86_64-w64-mingw32-windres.exe",
            "x86_64-w64-mingw32-windres",
            "windres.exe",
            "windres",
        ],
        "x86" => &[
            "i686-w64-mingw32-windres.exe",
            "i686-w64-mingw32-windres",
            "windres.exe",
            "windres",
        ],
        "aarch64" => &[
            "aarch64-w64-mingw32-windres.exe",
            "aarch64-w64-mingw32-windres",
            "windres.exe",
            "windres",
        ],
        _ => &["windres.exe", "windres"],
    }
}

fn compile_rc_with_msvc_rc(rc_exe: &Path, assets_dir: &Path, rc_file: &Path, res_out: &Path) -> bool {
    let status = Command::new(rc_exe)
        .current_dir(assets_dir)
        .arg("/nologo")
        .arg("/fo")
        .arg(res_out)
        .arg(rc_file)
        .status();
    match status {
        Ok(s) if s.success() && res_out.is_file() => true,
        Ok(s) => {
            println!("cargo:warning=rc.exe ({}) failed with status {}", rc_exe.display(), s);
            false
        }
        Err(e) => {
            println!("cargo:warning=failed to invoke rc.exe ({}): {}", rc_exe.display(), e);
            false
        }
    }
}

fn compile_rc_with_zig(zig_exe: &Path, assets_dir: &Path, rc_file: &Path, res_out: &Path) -> bool {
    let status = Command::new(zig_exe)
        .current_dir(assets_dir)
        .arg("rc")
        .arg("/fo")
        .arg(res_out)
        .arg(rc_file)
        .status();
    match status {
        Ok(s) if s.success() && res_out.is_file() => true,
        Ok(s) => {
            println!("cargo:warning=zig rc ({}) failed with status {}", zig_exe.display(), s);
            false
        }
        Err(e) => {
            println!("cargo:warning=failed to invoke zig rc ({}): {}", zig_exe.display(), e);
            false
        }
    }
}

fn compile_rc_with_windres(windres: &Path, assets_dir: &Path, rc_file: &Path, obj_out: &Path) -> bool {
    let status = Command::new(windres)
        .current_dir(assets_dir)
        .arg("-i")
        .arg(rc_file)
        .arg("-O")
        .arg("coff")
        .arg("-o")
        .arg(obj_out)
        .status();
    match status {
        Ok(s) if s.success() && obj_out.is_file() => true,
        Ok(s) => {
            println!("cargo:warning=windres ({}) failed with status {}", windres.display(), s);
            false
        }
        Err(e) => {
            println!("cargo:warning=failed to invoke windres ({}): {}", windres.display(), e);
            false
        }
    }
}

fn main() {
    println!("cargo:rerun-if-changed=assets/app.rc");
    println!("cargo:rerun-if-changed=assets/app.ico");
    println!("cargo:rerun-if-changed=assets/app_icon_64.rgba");
    for env_key in [
        "WINDRES",
        "RC",
        "ZIG",
        "PATH",
        "WindowsSdkDir",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "AK_REQUIRE_RESOURCES",
    ] {
        println!("cargo:rerun-if-env-changed={env_key}");
    }

    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }

    let require_resources = env::var("AK_REQUIRE_RESOURCES").as_deref() == Ok("1")
        || env::var("PROFILE").as_deref() == Ok("release");

    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let assets_dir = manifest_dir.join("assets");
    let rc_file = assets_dir.join("app.rc");
    let ico_file = assets_dir.join("app.ico");

    if !rc_file.is_file() || !ico_file.is_file() {
        let msg = format!(
            "missing Windows resource inputs: {} or {}",
            rc_file.display(),
            ico_file.display()
        );
        if require_resources {
            panic!("Required Windows resources cannot be embedded: {msg}");
        }
        println!("cargo:warning=skipping Windows icon resource embedding: {msg}");
        return;
    }

    let target_env = env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    let target_arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_else(|_| "x86_64".to_string());
    let arch_dir = match target_arch.as_str() {
        "x86" => "x86",
        "aarch64" => "arm64",
        _ => "x64",
    };

    if target_env == "gnu" {
        let obj_out = out_dir.join("ak_companion_icon.o");
        let windres_candidates = gnu_windres_candidates(&target_arch);
        if let Some(windres) =
            find_program_from_env("WINDRES").or_else(|| find_program_on_path(windres_candidates))
        {
            if compile_rc_with_windres(&windres, &assets_dir, &rc_file, &obj_out) {
                println!("cargo:rustc-link-arg-bins={}", obj_out.display());
                return;
            }
        }
    }

    let res_out = out_dir.join("ak_companion_icon.res");

    if let Some(rc_exe) = find_program_from_env("RC")
        .or_else(|| find_program_on_path(&["rc.exe", "llvm-rc.exe", "llvm-rc"]))
        .or_else(|| find_windows_kit_rc(arch_dir))
    {
        if compile_rc_with_msvc_rc(&rc_exe, &assets_dir, &rc_file, &res_out) {
            println!("cargo:rustc-link-arg-bins={}", res_out.display());
            return;
        }
    }

    if let Some(zig_exe) = find_zig_in_workspace(&manifest_dir) {
        if compile_rc_with_zig(&zig_exe, &assets_dir, &rc_file, &res_out) {
            println!("cargo:rustc-link-arg-bins={}", res_out.display());
            return;
        }
    }

    if require_resources {
        panic!(
            "No working Windows resource compiler (WINDRES / rc.exe / llvm-rc / zig rc) found for target {target_arch}-{target_env}; refusing to produce release binary without embedded PE icon & version resources."
        );
    }

    println!(
        "cargo:warning=No Windows resource compiler (rc.exe / windres / zig rc) found; ArknightsCS.exe will build without embedded PE icon."
    );
}
