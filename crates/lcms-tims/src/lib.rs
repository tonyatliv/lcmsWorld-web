//! Native-only Bruker timsTOF `.d` reader for `lcms-cli` (PLAN_MOBILITY 2.2).
//! `lcms-core` and `lcms-wasm` never depend on this crate.

use std::path::Path;

mod read;
mod source;

pub use read::TimsError;
pub use source::TimsSource;

/// Returns true when `path` is a Bruker TDF `.d` directory (`analysis.tdf` + `analysis.tdf_bin`).
pub fn is_tdf_folder(path: &Path) -> bool {
    path.is_dir() && path.join("analysis.tdf").is_file() && path.join("analysis.tdf_bin").is_file()
}

/// Opens a Bruker `.d` run folder as a `ScanSource` yielding summed MS1 scans and, when
/// `mobility` is true, raw mobility frame blocks.
pub fn open(path: &Path, mobility: bool) -> Result<TimsSource, TimsError> {
    let path_str = path.to_str().ok_or_else(|| TimsError::NonUtf8Path {
        path: path.display().to_string(),
    })?;
    let tdf_len = std::fs::metadata(path.join("analysis.tdf"))
        .map_err(|err| TimsError::Io {
            path: path.join("analysis.tdf").display().to_string(),
            err,
        })?
        .len();
    let bin_len = std::fs::metadata(path.join("analysis.tdf_bin"))
        .map_err(|err| TimsError::Io {
            path: path.join("analysis.tdf_bin").display().to_string(),
            err,
        })?
        .len();
    let run = read::open_run(path_str)?;
    Ok(TimsSource::new(run, mobility, tdf_len + bin_len))
}

#[cfg(test)]
mod tests;
