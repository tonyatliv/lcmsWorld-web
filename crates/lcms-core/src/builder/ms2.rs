// Builder: the MS2 store (MS2 plan 1.5-1.7): index, DIA windows, peak blocks.

use super::*;

impl<S: ScanSource, K: Sink, P: FnMut(u64, u64)> Builder<S, K, P> {
    /// Index one MS2 spectrum. Peaks are buffered until the DDA/DIA decision,
    /// then filtered and appended to the open peak block.
    pub(super) fn add_ms2(&mut self, scan: Scan) -> Result<(), BuildError> {
        let info = scan.ms2.unwrap();
        let decoded = !scan.mz.is_empty();
        if decoded {
            self.ms2_peaks_source += scan.mz.len() as u64;
        }
        if info.iso_lo.is_finite() && info.iso_hi.is_finite() {
            self.ms2_bounds_seen += 1;
            self.count_pair(info.iso_lo as f32, info.iso_hi as f32);
        }
        if self.ms2_decided.is_none() {
            self.ms2_pending.push(PendingMs2 { scan });
            if self.ms2_bounds_seen >= consts::MS2_DECIDE_BUFFER {
                self.decide_ms2()?;
            }
            return Ok(());
        }
        self.emit_ms2(scan, info)
    }

    fn count_pair(&mut self, lo: f32, hi: f32) {
        let key = (lo.to_bits(), hi.to_bits());
        let idx = match self.ms2_pair_index.get(&key) {
            Some(&i) => i,
            None => {
                let i = self.ms2_pair_order.len();
                self.ms2_pair_order.push(key);
                self.ms2_pair_count.push(0);
                self.ms2_pair_index.insert(key, i);
                i
            }
        };
        self.ms2_pair_count[idx] += 1;
    }

    /// 1.6: round bounds to 0.01 m/z; DIA when (w <= 1000 and every pair
    /// occurs >= 3 times) or (n / w >= 5); no bounds at all -> Unknown.
    fn decide_ms2(&mut self) -> Result<(), BuildError> {
        let bounds: Vec<(f64, f64)> = self
            .ms2_pending
            .iter()
            .map(|p| {
                let info = p.scan.ms2.unwrap();
                (info.iso_lo, info.iso_hi)
            })
            .collect();
        let acq = classify_ms2(&bounds);
        self.ms2_decided = Some(acq);
        let pending = std::mem::take(&mut self.ms2_pending);
        for p in pending {
            let info = p.scan.ms2.unwrap();
            self.emit_ms2(p.scan, info)?;
        }
        Ok(())
    }

    /// Effective per-window peak cap: explicit `top:N`, else 50 for DIA and
    /// 20 for DDA/unknown (1.7).
    pub(super) fn ms2_top_n(&self) -> Option<u32> {
        match self.options.ms2 {
            Ms2Mode::Off => None,
            Ms2Mode::All => None,
            Ms2Mode::Top(Some(n)) => Some(n),
            Ms2Mode::Top(None) => Some(match self.ms2_decided {
                Some(Ms2Acquisition::Dia) => 50,
                _ => 20,
            }),
        }
    }

    /// 1.7: drop zero-intensity peaks; top N per 100 m/z window (ties: lower
    /// m/z wins), output in m/z order. Input is m/z-ascending from the reader.
    fn filter_ms2_peaks(&self, mz: &[f64], intensity: &[f32]) -> Option<(Vec<f64>, Vec<f32>)> {
        match self.options.ms2 {
            Ms2Mode::Off => None,
            Ms2Mode::All => {
                let mut m = Vec::new();
                let mut i = Vec::new();
                for (&x, &v) in mz.iter().zip(intensity.iter()) {
                    if v != 0.0 {
                        m.push(x);
                        i.push(v);
                    }
                }
                Some((m, i))
            }
            Ms2Mode::Top(_) => {
                let top_n = self.ms2_top_n().unwrap_or(20) as usize;
                let window_mz = consts::MS2_WINDOW_MZ;
                // window index -> peak indices; keep top_n by (intensity desc,
                // m/z asc) per window
                let mut groups: BTreeMap<i64, Vec<usize>> = BTreeMap::new();
                for (k, (&x, &v)) in mz.iter().zip(intensity.iter()).enumerate() {
                    if v == 0.0 {
                        continue;
                    }
                    groups
                        .entry((x / window_mz).floor() as i64)
                        .or_default()
                        .push(k);
                }
                let mut keep: Vec<usize> = Vec::new();
                for idxs in groups.values() {
                    if idxs.len() <= top_n {
                        keep.extend(idxs);
                    } else {
                        let mut sorted = idxs.clone();
                        sorted.sort_by(|&a, &b| {
                            intensity[b]
                                .total_cmp(&intensity[a])
                                .then_with(|| mz[a].total_cmp(&mz[b]))
                        });
                        keep.extend(sorted.into_iter().take(top_n));
                    }
                }
                keep.sort_unstable();
                let m: Vec<f64> = keep.iter().map(|&k| mz[k]).collect();
                let i: Vec<f32> = keep.iter().map(|&k| intensity[k]).collect();
                Some((m, i))
            }
        }
    }

    /// Write one MS2 index record and append its (filtered) peaks to the open
    /// peak block.
    fn emit_ms2(&mut self, scan: Scan, info: crate::mzml::Ms2Info) -> Result<(), BuildError> {
        let peaks = if scan.mz.is_empty() {
            None
        } else {
            self.filter_ms2_peaks(&scan.mz, &scan.intensity)
        };
        // close the open block before this spectrum when a limit is reached
        if let Some(open) = &self.open_block {
            let spectra = self.m2ix.len() - open.first_ix;
            if spectra >= self.options.m2bk_max_spectra
                || open.mz.len() >= self.options.m2bk_max_peaks
            {
                self.close_ms2_block()?;
            }
        }
        let mut flags = 0u8;
        if scan.mode == SpectrumMode::Centroid {
            flags |= MS2_FLAG_CENTROID;
        }
        if info.precursor_is_target {
            flags |= MS2_FLAG_TARGET;
        }
        let rec = Ms2Record {
            rt: scan.rt_seconds,
            precursor_mz: info.precursor_mz,
            iso_lo: info.iso_lo as f32,
            iso_hi: info.iso_hi as f32,
            spectrum_index: scan.spectrum_index,
            parent_index: if info.parent_index == u32::MAX {
                MS2_NO_PARENT
            } else {
                info.parent_index
            },
            window: MS2_NO_WINDOW, // filled when the tail is written (DIA)
            charge: info.charge.min(255) as u8,
            flags,
            block: MS2_NO_BLOCK,
            first_peak: 0,
            n_peaks: 0,
            collision_energy: info.collision_energy as f32,
            precursor_intensity: info.precursor_intensity as f32,
        };
        let ix = self.m2ix.len();
        self.m2ix.push(rec);
        if !scan.native_id.is_empty() {
            let mut id = scan.native_id.as_bytes().to_vec();
            id.truncate(consts::SIDS_MAX_ID_BYTES);
            self.sids.push(NativeId {
                spectrum_index: scan.spectrum_index,
                id,
            });
        }
        let Some((mz, intensity)) = peaks else {
            return Ok(());
        };
        let open = self.open_block.get_or_insert(OpenBlock {
            first_ix: ix,
            mz: Vec::new(),
            intensity: Vec::new(),
        });
        let first_peak = open.mz.len() as u32;
        let n_peaks = mz.len() as u32;
        open.mz.extend_from_slice(&mz);
        open.intensity.extend_from_slice(&intensity);
        debug_assert!(self.m2ix.len() - open.first_ix <= self.options.m2bk_max_spectra);
        self.ms2_peaks_stored += n_peaks as u64;
        let rec = &mut self.m2ix[ix];
        rec.first_peak = first_peak;
        rec.n_peaks = n_peaks;
        Ok(())
    }

    /// Write the open block's payload (interleaved with tile payloads) and
    /// point its M2IX records at it.
    fn close_ms2_block(&mut self) -> Result<(), BuildError> {
        let Some(open) = self.open_block.take() else {
            return Ok(());
        };
        if open.first_ix >= self.m2ix.len() {
            return Ok(()); // no spectra in the block
        }
        let (raw, enc) = if payload_encoding(&self.options) == format::ENCODING_PACK {
            (
                format::encode_ms2_packed(&open.mz, &open.intensity, self.options.intensity),
                format::ENCODING_PACK,
            )
        } else {
            let raw_len = open.mz.len() * 8 + open.intensity.len() * 4;
            let mut raw = Vec::with_capacity(raw_len);
            for v in &open.mz {
                raw.extend_from_slice(&v.to_le_bytes());
            }
            for v in &open.intensity {
                raw.extend_from_slice(&v.to_le_bytes());
            }
            (raw, 1)
        };
        let (offset, length, raw_length) = self.put_payload(&raw)?;
        let spectrum_count = (self.m2ix.len() - open.first_ix) as u32;
        let peak_count = open.mz.len() as u32;
        debug_assert_eq!(open.mz.len(), open.intensity.len());
        debug_assert!((spectrum_count as usize) <= self.options.m2bk_max_spectra);
        let block_ix = self.m2bk.len() as u32;
        for rec in &mut self.m2ix[open.first_ix..open.first_ix + spectrum_count as usize] {
            rec.block = block_ix;
            rec.flags |= MS2_FLAG_PEAKS;
        }
        self.m2bk.push(Ms2Block {
            offset,
            length,
            raw_length,
            first_spectrum: open.first_ix as u32,
            spectrum_count,
            peak_count,
            encoding: enc,
        });
        Ok(())
    }

    /// Input ended: decide from whatever was buffered, emit it, close the last
    /// open block (1.5: "the last open block is closed in finish()").
    pub(super) fn finish_ms2_input(&mut self) -> Result<(), BuildError> {
        if self.ms2_decided.is_none() && !self.ms2_pending.is_empty() {
            self.decide_ms2()?;
        } else if self.ms2_decided.is_none() {
            self.ms2_decided = Some(Ms2Acquisition::Unknown);
        }
        self.close_ms2_block()
    }

    /// 1.5: DIA window table from the whole run's pairs (count >= 3, first-seen
    /// order, cap 4096), sorted by lo; also fills every record's `window`.
    pub(super) fn ms2_window_table(&mut self) -> Vec<DiaWindow> {
        if self.ms2_decided != Some(Ms2Acquisition::Dia) {
            return Vec::new();
        }
        let mut chosen: Vec<(u32, u32)> = Vec::new();
        for (i, &key) in self.ms2_pair_order.iter().enumerate() {
            if self.ms2_pair_count[i] >= 3 && chosen.len() < 4096 {
                chosen.push(key);
            }
        }
        chosen.sort_by(|a, b| {
            f32::from_bits(a.0)
                .total_cmp(&f32::from_bits(b.0))
                .then_with(|| f32::from_bits(a.1).total_cmp(&f32::from_bits(b.1)))
        });
        let index: HashMap<(u32, u32), u16> = chosen
            .iter()
            .enumerate()
            .map(|(i, k)| (*k, i as u16))
            .collect();
        for rec in &mut self.m2ix {
            let key = (rec.iso_lo.to_bits(), rec.iso_hi.to_bits());
            rec.window = index.get(&key).copied().unwrap_or(MS2_NO_WINDOW);
        }
        chosen
            .iter()
            .map(|&(lo, hi)| DiaWindow {
                lo: f32::from_bits(lo) as f64,
                hi: f32::from_bits(hi) as f64,
            })
            .collect()
    }
}
