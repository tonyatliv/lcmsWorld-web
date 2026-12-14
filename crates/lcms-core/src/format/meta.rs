// META: the JSON metadata section (PLAN.md Part B4).

use super::*;

// --- META --------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SpectrumMode {
    Profile,
    Centroid,
    Mixed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaSource {
    pub name: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaOptions {
    pub min_intensity: Option<f32>,
    pub ms_level: u32,
}

/// D5: present only in the provisional META of a file still being built.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ProvisionalInfo {
    pub bytes_consumed: u64,
    pub source_size_bytes: u64,
}

/// MS2 plan 1.4: acquisition details, so a later live view can fix its axes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaAcquisition {
    /// "complete" now; "acquiring" is reserved for live viewing.
    pub status: String,
    /// Instrument MS1 scan window, m/z; null if unknown.
    pub scan_range: Option<[f64; 2]>,
    /// Seconds; null if unknown.
    pub planned_rt_max: Option<f64>,
}

/// MS2 plan 1.8: which MS1 scan type was kept, and what was skipped.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaMs1Selection {
    pub key: String,
    pub kept: u64,
    pub skipped: u64,
    /// At most 10 entries, counted per skipped type key.
    pub others: std::collections::BTreeMap<String, u64>,
}

/// MS2 plan 1.4/1.7: how MS2 was acquired and filtered.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaMs2 {
    pub acquisition: Ms2Acquisition,
    pub peaks: Ms2PeaksMode,
    /// Per 100 m/z window; null unless peaks == Top.
    pub top_n: Option<u32>,
    pub window_mz: f64,
    /// MS2 spectra in the index.
    pub spectra: u64,
    /// Peaks before filtering.
    pub peaks_source: u64,
    pub peaks_stored: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Ms2Acquisition {
    Dda,
    Dia,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Ms2PeaksMode {
    Top,
    All,
    Off,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Meta {
    pub format_version: u32,
    pub builder: String,
    pub source: MetaSource,
    pub options: MetaOptions,
    pub faithful: bool,
    pub spectrum_mode: SpectrumMode,
    pub mz_min: f64,
    pub mz_max: f64,
    pub rt_min: f64,
    pub rt_max: f64,
    pub intensity_max: f32,
    pub scan_count: u64,
    pub point_count: u64,
    pub grid_w: u32,
    pub grid_h: u32,
    pub leaf_max_points: u32,
    pub gap_mz: f64,
    /// D5: set on provisional (checkpoint) META; absent (not serialized) in final files.
    /// Decoders must ignore unknown keys; serde's default handles missing here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provisional: Option<ProvisionalInfo>,
    /// MS2 plan 1.4: absent in old files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acquisition: Option<MetaAcquisition>,
    /// MS2 plan 1.8: absent when no MS1 scan was skipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ms1_selection: Option<MetaMs1Selection>,
    /// MS2 plan 1.4: absent in files without MS2.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ms2: Option<MetaMs2>,
    /// PLAN_COMPRESS 1.6: absent in files older than minor 3.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub storage: Option<MetaStorage>,
    /// PLAN_MOBILITY 1.1: absent in files without mobility sections.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mobility: Option<MetaMobility>,
}

/// PLAN_COMPRESS 1.6: how intensities and grids are stored in the file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MetaStorage {
    pub losstype: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intensity_rel_error: Option<f64>,
    pub mz: String,
    pub grid: String,
}

impl Meta {
    pub fn encode(&self) -> Result<Vec<u8>, FormatError> {
        serde_json::to_vec(self).map_err(|e| FormatError::Meta(e.to_string()))
    }

    pub fn decode(buf: &[u8]) -> Result<Meta, FormatError> {
        serde_json::from_slice(buf).map_err(|e| FormatError::Meta(e.to_string()))
    }
}
