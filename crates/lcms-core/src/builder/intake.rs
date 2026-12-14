// Builder: construction and MS1 scan intake (MS1 key selection, timing).

use super::*;

impl<S: ScanSource, K: Sink, P: FnMut(u64, u64)> Builder<S, K, P> {
    pub(super) fn new(mut source: S, sink: K, options: BuilderOptions, progress: P) -> Self {
        // MS2 plan 1.7: decode MS2 peak arrays only when the mode wants them.
        source.set_ms2_peaks(options.ms2 != Ms2Mode::Off);
        Builder {
            source,
            sink,
            options,
            progress,
            payload_pos: consts::HEADER_SIZE as u64,
            nodes: Vec::new(),
            child_ids: Vec::new(),
            scans: Vec::new(),
            roots: Vec::new(),
            strip: Vec::new(),
            strip_points: 0,
            strip_mz_min: f64::MAX,
            strip_mz_max: f64::MIN,
            mz_min: f64::MAX,
            mz_max: f64::MIN,
            rt_min: 0.0,
            last_rt_end: 0.0,
            intensity_max: 0.0f32,
            point_count: 0,
            written_point_count: 0,
            any_profile: false,
            any_centroid: false,
            gap_samples: Vec::new(),
            dropped_points: false,
            last_scan_rt: None,
            prev_strip_last_rt: None,
            scans_seen: 0,
            slice_lo: 0.0,
            slice_w: 0.0,
            strips_built: 0,
            srcm: None,
            srcm_invalid: false,
            t_read_s: 0.0,
            t_tiles_s: 0.0,
            t_compress_s: 0.0,
            t_write_s: 0.0,
            ms1_pending: VecDeque::new(),
            ms1_key: None,
            ms1_kept: 0,
            ms1_skipped: 0,
            ms1_others: BTreeMap::new(),
            ms1_first_window: None,
            ms2_decided: None,
            ms2_pending: Vec::new(),
            ms2_bounds_seen: 0,
            ms2_pair_index: HashMap::new(),
            ms2_pair_order: Vec::new(),
            ms2_pair_count: Vec::new(),
            m2ix: Vec::new(),
            m2bk: Vec::new(),
            open_block: None,
            sids: Vec::new(),
            ms2_peaks_source: 0,
            ms2_peaks_stored: 0,
            ms3plus_seen: 0,
            ms2_bare_seen: 0,
            generation: 0,
            mobx: Vec::new(),
        }
    }

    /// Pull at most `max_scans` scans. Returns early when a strip has been built
    /// or the input has ended (the final partial strip is built before
    /// InputEnded) (D5). MS2 plan 1.8: the first `MS1_TYPE_BUFFER` MS1 scans are
    /// buffered to pick the kept scan-type key; MS2 spectra (1.11) go to the
    /// MS2 store; MS3+ are counted and ignored.
    pub(super) fn step(&mut self, max_scans: usize) -> Result<StepStatus, BuildError> {
        for _ in 0..max_scans {
            // Replay buffered MS1 scans first (their type key is already decided).
            if self.ms1_key.is_some() && !self.ms1_pending.is_empty() {
                let scan = self.ms1_pending.pop_front().unwrap();
                if Some(&scan.type_key) != self.ms1_key.as_ref() {
                    self.count_ms1_skipped(&scan.type_key);
                    continue;
                }
                if self.process_ms1(&scan)? {
                    return Ok(StepStatus::StripBuilt);
                }
                continue;
            }
            let t0 = Timer::start();
            let next = self
                .source
                .next_spectrum()
                .map_err(|e| BuildError::Source(e.0.to_string()))?;
            self.t_read_s += t0.elapsed();
            let scan = match next {
                None => {
                    // decide MS1 selection and MS2 DDA/DIA from what was seen
                    if self.ms1_key.is_none() && !self.ms1_pending.is_empty() {
                        self.decide_ms1_key();
                    }
                    while let Some(scan) = self.ms1_pending.pop_front() {
                        if Some(&scan.type_key) != self.ms1_key.as_ref() {
                            self.count_ms1_skipped(&scan.type_key);
                            continue;
                        }
                        self.process_ms1(&scan)?;
                    }
                    if !self.strip.is_empty() {
                        self.build_strip(None)?;
                    }
                    self.finish_ms2_input()?;
                    return Ok(StepStatus::InputEnded);
                }
                Some(mut scan) => {
                    if scan.ms_level == 1 {
                        scan.type_key = normalize_ms1_key(&scan.type_key);
                    }
                    scan
                }
            };
            match scan.ms_level {
                1 => {
                    if self.ms1_key.is_none() {
                        self.ms1_pending.push_back(scan);
                        if self.ms1_pending.len() >= consts::MS1_TYPE_BUFFER {
                            self.decide_ms1_key();
                        }
                        continue;
                    }
                    if Some(&scan.type_key) != self.ms1_key.as_ref() {
                        self.count_ms1_skipped(&scan.type_key);
                        continue;
                    }
                    if self.process_ms1(&scan)? {
                        return Ok(StepStatus::StripBuilt);
                    }
                }
                2 => {
                    // DECISION (C4): an MS2 with no precursor information at all
                    // ("bare", e.g. the legacy synth preset) is not indexed.
                    if scan.ms2.is_none() {
                        self.ms2_bare_seen += 1;
                        continue;
                    }
                    self.add_ms2(scan)?;
                }
                _ => {
                    self.ms3plus_seen += 1;
                }
            }
        }
        Ok(StepStatus::Working)
    }

    /// The MS1 pipeline for a kept scan. Returns true when a strip was built.
    fn process_ms1(&mut self, scan: &Scan) -> Result<bool, BuildError> {
        if let Some(l) = self.last_scan_rt {
            if scan.rt_seconds <= l {
                return Err(BuildError::NotSequential {
                    spectrum_index: scan.spectrum_index,
                    rt: scan.rt_seconds,
                });
            }
        }
        if self.last_scan_rt.is_none() {
            self.rt_min = scan.rt_seconds;
            if self.ms1_first_window.is_none() {
                self.ms1_first_window = scan.scan_window;
            }
        }
        self.last_scan_rt = Some(scan.rt_seconds);
        self.scans_seen += 1;
        self.ms1_kept += 1;
        if !scan.native_id.is_empty() {
            self.sids.push(NativeId {
                spectrum_index: scan.spectrum_index,
                id: scan.native_id.as_bytes().to_vec(),
            });
        }
        if scan.mode == SpectrumMode::Profile {
            self.any_profile = true;
        }
        if scan.mode == SpectrumMode::Centroid {
            self.any_centroid = true;
        }
        self.collect_gap_samples(scan);

        let mobx_index = if self.options.mobility {
            if let Some(raw) = &scan.mobility {
                let (n_points, max_int) = format::frame_summary(raw)?;
                let (offset, length, raw_length) = self.put_payload(raw)?;
                let scan_id = (self.scans_seen - 1) as u32;
                let idx = self.mobx.len();
                self.mobx.push(MobilityRecord {
                    scan_id,
                    n_points,
                    offset,
                    length,
                    raw_length,
                    max_intensity: max_int as f32,
                    encoding: 1,
                });
                Some(idx)
            } else {
                None
            }
        } else {
            None
        };

        let n = self.filter_and_count(scan);
        let would_exceed = !self.strip.is_empty()
            && (self.strip_points + n > self.options.strip_max_points
                || self.strip.len() + 1 > self.options.strip_max_scans);
        if would_exceed {
            // finish the current strip; `scan` supplies its last rt_end
            self.build_strip(Some(scan.rt_seconds))?;
            let ss = self.take_strip_scan(scan, mobx_index);
            if !ss.mz.is_empty() {
                self.strip_mz_min = self.strip_mz_min.min(ss.mz[0]);
                self.strip_mz_max = self.strip_mz_max.max(ss.mz[ss.mz.len() - 1]);
                self.strip_points += ss.mz.len();
            }
            self.strip.push(ss);
            return Ok(true);
        }
        let ss = self.take_strip_scan(scan, mobx_index);
        if !ss.mz.is_empty() {
            let lo = ss.mz[0];
            let hi = ss.mz[ss.mz.len() - 1];
            self.strip_mz_min = self.strip_mz_min.min(lo);
            self.strip_mz_max = self.strip_mz_max.max(hi);
            self.strip_points += ss.mz.len();
        }
        self.strip.push(ss);
        Ok(false)
    }

    fn count_ms1_skipped(&mut self, key: &str) {
        self.ms1_skipped += 1;
        *self.ms1_others.entry(key.to_string()).or_insert(0) += 1;
    }

    /// 1.8: most common type key among the buffered scans wins; the first seen
    /// key wins a tie.
    fn decide_ms1_key(&mut self) {
        let mut order: Vec<&String> = Vec::new();
        let mut counts: BTreeMap<&String, u64> = BTreeMap::new();
        for s in &self.ms1_pending {
            if !counts.contains_key(&s.type_key) {
                order.push(&s.type_key);
            }
            *counts.entry(&s.type_key).or_insert(0) += 1;
        }
        let mut best: Option<(&String, u64)> = None;
        for k in order {
            let c = counts[k];
            if best.is_none_or(|(_, bc)| c > bc) {
                best = Some((k, c));
            }
        }
        self.ms1_key = Some(best.map(|(k, _)| k.clone()).unwrap_or_default());
    }
}
