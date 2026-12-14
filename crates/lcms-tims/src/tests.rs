use std::path::PathBuf;

use lcms_core::builder::ScanSource;

use crate::read::{open_run, read_ms1_frame};
use crate::{is_tdf_folder, open};

const DIA_SUBPATH: &str = "PXD029836/20211103_PRO2_LS_01_MA_HeLa_200_SDC_NS_RE2_1_1418.d";

#[test]
fn real_timstof_dia_run_metadata_and_frames() {
    let Ok(base) = std::env::var("LCMS_TIMSTOF") else {
        eprintln!("not run: LCMS_TIMSTOF not set");
        return;
    };
    let run_path = PathBuf::from(&base).join(DIA_SUBPATH);
    if !is_tdf_folder(&run_path) {
        eprintln!(
            "not run: LCMS_TIMSTOF not set (missing {})",
            run_path.display()
        );
        return;
    }

    let run = open_run(run_path.to_str().unwrap()).unwrap();
    assert_eq!(run.ms1.len(), 3993);
    assert_eq!(run.ms2_frames, 63882);
    assert_eq!(run.scan_count, 918);
    assert!(
        (run.mz_intercept - 10.0).abs() <= 1e-9,
        "mz_intercept = {}",
        run.mz_intercept
    );

    let mut acc = Vec::new();
    let mut touched = Vec::new();
    for k in [0usize, 999, 2999] {
        let f = read_ms1_frame(&run, k, &mut acc, &mut touched).unwrap();
        let raw_sum: f64 = f.intensity.iter().map(|&v| f64::from(v)).sum();
        let summed_tic: f64 = f.summed_intensity.iter().map(|&v| f64::from(v)).sum();
        assert!(
            (raw_sum - summed_tic).abs() <= 1e-5 * raw_sum.max(1.0),
            "frame {k}: raw_sum {raw_sum} != summed_tic {summed_tic}"
        );
    }

    let mut src = open(&run_path, true).unwrap();
    let mut prev_rt: Option<f64> = None;
    for k in 0..50 {
        let sc = src
            .next_scan()
            .map_err(|e| e.0.to_string())
            .unwrap()
            .expect("scan");
        if let Some(p) = prev_rt {
            assert!(
                sc.rt_seconds > p,
                "frame {k}: RT {} not above {p}",
                sc.rt_seconds
            );
        }
        prev_rt = Some(sc.rt_seconds);
        assert!(sc.mobility.is_some());
    }
    eprintln!(
        "lcms-tims check ok: {} MS1, {} MS2, {} scans, intercept {:.9}, slope {:.9e}",
        run.ms1.len(),
        run.ms2_frames,
        run.scan_count,
        run.mz_intercept,
        run.mz_slope
    );
}
