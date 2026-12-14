// Builder: strips, root tiles and the tail (directory, TIDX, SCAN, META, checkpoints).

use super::*;

impl<S: ScanSource, K: Sink, P: FnMut(u64, u64)> Builder<S, K, P> {
    pub(super) fn filter_and_count(&mut self, scan: &Scan) -> usize {
        match self.options.min_intensity {
            None => scan.mz.len(),
            Some(t) => {
                let kept = scan.intensity.iter().filter(|i| **i >= t).count();
                if kept != scan.mz.len() {
                    self.dropped_points = true;
                }
                kept
            }
        }
    }

    pub(super) fn take_strip_scan(&mut self, scan: &Scan, mobx_index: Option<usize>) -> StripScan {
        let (mz, intensity) = match self.options.min_intensity {
            None => (scan.mz.clone(), scan.intensity.clone()),
            Some(t) => {
                let mut mz = Vec::new();
                let mut intensity = Vec::new();
                for (x, i) in scan.mz.iter().zip(&scan.intensity) {
                    if *i >= t {
                        mz.push(*x);
                        intensity.push(*i);
                    }
                }
                (mz, intensity)
            }
        };
        for (i, x) in intensity.iter().zip(mz.iter()) {
            self.intensity_max = self.intensity_max.max(*i);
            self.mz_min = self.mz_min.min(*x);
            self.mz_max = self.mz_max.max(*x);
            self.point_count += 1;
        }
        StripScan {
            spectrum_index: scan.spectrum_index,
            mode: scan.mode,
            rt: scan.rt_seconds,
            rt_end: scan.rt_seconds, // replaced at strip build
            mz,
            intensity,
            mobx_index,
        }
    }

    pub(super) fn collect_gap_samples(&mut self, scan: &Scan) {
        if self.gap_samples.len() >= 1_000_000 || self.scans_seen > 100 {
            return; // first 100 MS1 scans only, with a memory cap
        }
        let diffs = scan.mz.len().saturating_sub(1);
        let stride = (diffs / 10_000).max(1);
        for w in scan.mz.windows(2).step_by(stride) {
            self.gap_samples.push((w[1] - w[0]) as f32);
        }
    }

    pub(super) fn build_strip(&mut self, next_rt: Option<f64>) -> Result<(), BuildError> {
        let t_start = Timer::start();
        let comp0 = self.t_compress_s;
        let write0 = self.t_write_s;
        let r = self.build_strip_inner(next_rt);
        let el = t_start.elapsed();
        self.t_tiles_s += el - (self.t_compress_s - comp0) - (self.t_write_s - write0);
        r
    }

    fn build_strip_inner(&mut self, next_rt: Option<f64>) -> Result<(), BuildError> {
        let mut strip = std::mem::take(&mut self.strip);
        if strip.is_empty() {
            self.strip = strip;
            return Ok(());
        }
        let (strip_mz_min, strip_mz_max) = (self.strip_mz_min, self.strip_mz_max);
        // rt_end: every scan ends where the next begins (B4).
        for i in 0..strip.len() - 1 {
            strip[i].rt_end = strip[i + 1].rt;
        }
        let prev_rt = if strip.len() >= 2 {
            Some(strip[strip.len() - 2].rt)
        } else {
            self.prev_strip_last_rt
        };
        let li = strip.len() - 1;
        let last_rt = strip[li].rt;
        strip[li].rt_end = match next_rt {
            Some(rt) => rt,
            None => match prev_rt {
                Some(p) if last_rt > p => last_rt + (last_rt - p),
                _ => last_rt + 1.0,
            },
        };
        self.last_rt_end = strip[li].rt_end;
        self.prev_strip_last_rt = Some(last_rt);

        // SCAN table (B4): one record per MS1 scan, in file order.
        self.written_point_count += strip.iter().map(|s| s.mz.len() as u64).sum::<u64>();
        for s in strip.iter() {
            let scan_idx = self.scans.len() as u32;
            if let Some(mi) = s.mobx_index {
                debug_assert_eq!(self.mobx[mi].scan_id, scan_idx);
            }
            let tic: f64 = s.intensity.iter().map(|&i| i as f64).sum();
            // K2b part B: record the per-scan mode; bit 0 says the flags are valid.
            let flags = 1u32
                | if s.mode == SpectrumMode::Centroid {
                    2
                } else {
                    0
                };
            self.scans.push(ScanRecord {
                rt: s.rt,
                rt_end: s.rt_end,
                spectrum_index: s.spectrum_index,
                n_points: s.mz.len() as u32,
                tic: tic as f32,
                flags,
            });
        }
        (self.progress)(self.source.bytes_consumed(), self.scans.len() as u64);

        if strip_mz_min > strip_mz_max {
            return Ok(()); // no points in this strip: no tiles
        }
        let base = (self.scans.len() - strip.len()) as u32;
        // PLAN_FIX5: cut the strip into m/z slices on a lattice shared by all strips.
        if self.slice_w <= 0.0 {
            let slices = self.options.strip_mz_slices.max(1);
            self.slice_lo = strip_mz_min;
            self.slice_w = (root_hi(strip_mz_min, strip_mz_max) - strip_mz_min) / slices as f64;
        }
        let (slice_lo, slice_w) = (self.slice_lo, self.slice_w);
        let edge = |j: i64| slice_lo + (j as f64) * slice_w;
        // first and last slice that hold points of this strip (a later strip may reach
        // outside the first strip's range: the lattice simply continues)
        let mut j0 = ((strip_mz_min - slice_lo) / slice_w).floor() as i64;
        while edge(j0) > strip_mz_min {
            j0 -= 1;
        }
        while edge(j0 + 1) <= strip_mz_min {
            j0 += 1;
        }
        let mut j1 = ((strip_mz_max - slice_lo) / slice_w).floor() as i64;
        while edge(j1) > strip_mz_max {
            j1 -= 1;
        }
        while edge(j1 + 1) <= strip_mz_max {
            j1 += 1;
        }
        let ti = self.strips_built;
        self.strips_built += 1;
        // K3 step 3: the slices of a strip are independent. Build each one into a
        // SliceOutput (binning, sorting and payload compression included) - with
        // the `parallel` feature across rayon workers, in slice order - then
        // merge them here with the existing sequential code. The merge order is
        // the order the sequential builder used, so the file is identical.
        let js: Vec<i64> = (j0..=j1).collect();
        let ctx = SliceCtx {
            options: &self.options,
        };
        #[cfg(feature = "parallel")]
        let slice_outputs: Vec<SliceOutput> = {
            use rayon::prelude::*;
            js.into_par_iter()
                .map(|j| build_slice(&ctx, &strip, base, edge(j), edge(j + 1)))
                .collect::<Result<Vec<_>, BuildError>>()?
        };
        #[cfg(not(feature = "parallel"))]
        let slice_outputs: Vec<SliceOutput> = {
            let mut v = Vec::with_capacity(js.len());
            for j in js {
                v.push(build_slice(&ctx, &strip, base, edge(j), edge(j + 1))?);
            }
            v
        };
        for (out, j) in slice_outputs.into_iter().zip(j0..=j1) {
            let Some(root_local) = out.root else {
                continue;
            };
            let node_base = self.nodes.len();
            let arena_base = self.child_ids.len() as u32;
            self.child_ids
                .extend(out.child_ids.iter().map(|c| c + node_base as u32));
            for (li, mut node) in out.nodes.into_iter().enumerate() {
                node.child_start += arena_base;
                let payload = &out.payloads[li];
                let offset = self.payload_pos;
                let tw = Timer::start();
                self.sink.write_at(offset, payload)?;
                self.t_write_s += tw.elapsed();
                self.payload_pos += payload.len() as u64;
                node.offset = offset;
                self.nodes.push(node);
            }
            let id = node_base + root_local;
            let n = &self.nodes[id];
            self.roots.push(RootRep {
                mz_min: edge(j),
                mz_max: edge(j + 1),
                rt_min: n.rt_min,
                rt_max: n.rt_max,
                max_intensity: n.max_intensity,
                n_points: n.n_points as u64,
                node: id,
                rows: out.rows,
                ti,
                cj: j,
            });
        }
        {
            strip.clear();
            self.strip = strip;
            self.strip_points = 0;
            self.strip_mz_min = f64::MAX;
            self.strip_mz_max = f64::MIN;
            Ok(())
        }
    }

    pub(super) fn put_payload(&mut self, raw: &[u8]) -> Result<(u64, u32, u32), BuildError> {
        let tc = Timer::start();
        let z = format::compress(raw);
        self.t_compress_s += tc.elapsed();
        let offset = self.payload_pos;
        let tw = Timer::start();
        self.sink.write_at(offset, &z)?;
        self.t_write_s += tw.elapsed();
        self.payload_pos += z.len() as u64;
        Ok((offset, z.len() as u32, raw.len() as u32))
    }

    /// Root pyramid (B5 step 5, PLAN_FIX5). The roots form a table: one row per strip
    /// (time index `ti`), one column per m/z slice (`cj`). Each round halves the table
    /// along ONE axis by merging neighbouring pairs into a new parent tile:
    ///   time round: (ti, cj) and (ti ^ 1, cj) -> (ti / 2, cj)
    ///   m/z round:  (ti, cj) and (ti, cj ^ 1) -> (ti, cj / 2)
    /// The axis is the one whose grid cells are currently the smaller on the ground
    /// plane (which is 16/9 wide in m/z and 1 deep in time), so the cells of every level
    /// stay roughly square on screen and each level is one gentle step coarser.
    fn merge_roots(&mut self) -> Result<(), BuildError> {
        let mz_span = (self.mz_max - self.mz_min).max(1e-12);
        let rt_span = (self.last_rt_end - self.rt_min).max(1e-12);
        let w = self.options.grid_w as f64;
        while self.roots.len() > self.options.root_max.max(1) {
            let old = std::mem::take(&mut self.roots);
            let mut tis: Vec<usize> = old.iter().map(|r| r.ti).collect();
            tis.sort_unstable();
            tis.dedup();
            let mut cjs: Vec<i64> = old.iter().map(|r| r.cj).collect();
            cjs.sort_unstable();
            cjs.dedup();
            // mean size of one grid cell on the ground plane, per axis
            let mut cell_w = 0.0f64;
            let mut cell_d = 0.0f64;
            for r in &old {
                cell_w += (r.mz_max - r.mz_min) / mz_span * (16.0 / 9.0) / w;
                cell_d += (r.rt_max - r.rt_min) / rt_span / (r.rows.len().max(1) as f64);
            }
            let merge_time = if tis.len() <= 1 {
                false
            } else if cjs.len() <= 1 {
                true
            } else {
                cell_d <= cell_w
            };
            // group the pairs; BTreeMap keeps the result in (column, time) order
            let mut groups: std::collections::BTreeMap<(i64, usize), Vec<RootRep>> =
                std::collections::BTreeMap::new();
            for r in old {
                let key = if merge_time {
                    (r.cj, r.ti / 2)
                } else {
                    (r.cj.div_euclid(2), r.ti)
                };
                groups.entry(key).or_default().push(r);
            }
            let mut new_roots = Vec::with_capacity(groups.len());
            for ((cj, ti), chunk) in groups {
                let mut rep = if chunk.len() == 1 {
                    chunk.into_iter().next().unwrap() // no partner: carried up unchanged
                } else {
                    self.merge_reps(&chunk)?
                };
                rep.ti = ti;
                rep.cj = cj;
                new_roots.push(rep);
            }
            self.roots = new_roots;
        }
        Ok(())
    }

    /// One pyramid parent: a grid tile over the union of `chunk` (2 roots, side by side
    /// in time or in m/z), computed from the children's grid rows by maximum.
    fn merge_reps(&mut self, chunk: &[RootRep]) -> Result<RootRep, BuildError> {
        let mz_min = chunk.iter().map(|r| r.mz_min).fold(f64::INFINITY, f64::min);
        let mz_max = chunk
            .iter()
            .map(|r| r.mz_max)
            .fold(f64::NEG_INFINITY, f64::max);
        let rt_min = chunk.iter().map(|r| r.rt_min).fold(f64::INFINITY, f64::min);
        let rt_max = chunk
            .iter()
            .map(|r| r.rt_max)
            .fold(f64::NEG_INFINITY, f64::max);
        let n_points: u64 = chunk.iter().map(|r| r.n_points).sum();
        let max_intensity = chunk.iter().map(|r| r.max_intensity).fold(0.0f32, f32::max);

        // every child row, tagged with its child, in time order
        let mut src: Vec<(usize, &GridRow)> = Vec::new();
        for (ci, r) in chunk.iter().enumerate() {
            for row in &r.rows {
                src.push((ci, row));
            }
        }
        src.sort_by(|a, b| a.1.start.total_cmp(&b.1.start));
        // a slot = the child rows that start at the same time. Children side by side in
        // time give one row per slot; children side by side in m/z give one row of each
        // child per slot (they come from the same scans).
        let mut slot_first: Vec<usize> = Vec::new();
        for i in 0..src.len() {
            if i == 0 || src[i].1.start != src[i - 1].1.start {
                slot_first.push(i);
            }
        }
        let total = slot_first.len();
        let w = self.options.grid_w as usize;
        let h = (self.options.grid_h as usize).min(total).max(1);
        // consecutive slots are merged (max) down to at most grid_h rows; row_rt is the
        // midpoint of the merged span (B5 step 5)
        let mut row_rt = vec![0.0f32; h];
        let mut values = vec![0.0f32; w * h];
        let mut merged_rows = Vec::with_capacity(h);
        let pd = (mz_max - mz_min) / (w as f64);
        for g in 0..h {
            let a = slot_first[(total * g) / h];
            let b = if g + 1 == h {
                src.len()
            } else {
                slot_first[(total * (g + 1)) / h]
            };
            let mut start = f64::INFINITY;
            let mut end = f64::NEG_INFINITY;
            for (ci, row) in &src[a..b] {
                let child = &chunk[*ci];
                let cd = (child.mz_max - child.mz_min) / (w as f64);
                for c in 0..w {
                    let v = row.vals[c];
                    if v == 0.0 {
                        continue;
                    }
                    // map each child cell's centre m/z to a parent column, take max
                    let center = child.mz_min + (c as f64 + 0.5) * cd;
                    let col = (((center - mz_min) / pd) as usize).min(w - 1);
                    if v > values[g * w + col] {
                        values[g * w + col] = v;
                    }
                }
                start = start.min(row.start);
                end = end.max(row.end);
            }
            row_rt[g] = ((start + end) * 0.5 - rt_min) as f32;
            let mut vals = vec![0.0f32; w];
            vals.copy_from_slice(&values[g * w..g * w + w]);
            merged_rows.push(GridRow { start, end, vals });
        }

        let tile = GridTile::new(self.options.grid_w, h as u16, row_rt, values)?;
        let (payload, enc) = grid_payload(&self.options, &tile);
        let (offset, length, raw_length) = self.put_payload(&payload)?;
        let child_start = self.child_ids.len() as u32;
        self.child_ids.extend(chunk.iter().map(|r| r.node as u32));
        self.nodes.push(NodeDraft {
            kind: TILE_KIND_GRID,
            mz_min,
            mz_max,
            rt_min,
            rt_max,
            max_intensity,
            n_points: n_points as u32,
            grid_w: self.options.grid_w,
            grid_h: h as u16,
            offset,
            length,
            raw_length,
            encoding: enc,
            child_start,
            child_count: chunk.len() as u16,
            level: 0,
        });
        Ok(RootRep {
            mz_min,
            mz_max,
            rt_min,
            rt_max,
            max_intensity,
            n_points,
            node: self.nodes.len() - 1,
            rows: merged_rows,
            ti: 0,
            cj: 0,
        })
    }

    /// Write the tail (META, TIDX, SCAN, Directory) and rewrite the header
    /// (B5 step 6, D5). `roots` are the current root node ids; levels are
    /// computed into a local vector so a checkpoint must not mutate the
    /// builder. Returns (tail_offset, file_length, tile_count).
    fn write_tail(
        &mut self,
        roots: &[usize],
        complete: bool,
    ) -> Result<(u64, u64, u64), BuildError> {
        // MS2 plan 1.3: 1 for the first tail written, +1 for every later tail.
        self.generation += 1;
        // BFS order and levels (local; the checkpoint must not change the builder)
        let mut order: Vec<usize> = Vec::with_capacity(self.nodes.len());
        let mut queue: VecDeque<(usize, u16)> = roots.iter().map(|&r| (r, 0u16)).collect();
        while let Some((id, level)) = queue.pop_front() {
            self.nodes[id].level = level;
            order.push(id);
            let n = &self.nodes[id];
            let kids = &self.child_ids[n.child_start as usize..][..n.child_count as usize];
            for c in kids {
                queue.push_back((*c as usize, level + 1));
            }
        }
        debug_assert_eq!(order.len(), self.nodes.len());
        let pos_of: Vec<u32> = {
            let mut p = vec![u32::MAX; self.nodes.len()];
            for (i, id) in order.iter().enumerate() {
                p[*id] = i as u32;
            }
            p
        };
        // Encode TIDX records straight into the section buffer (no intermediate
        // Vec<TileRecord>: on huge inputs that copy alone was ~90 bytes per tile).
        let mut tidx_raw = format::tidx_header(order.len() as u32, roots.len() as u32);
        tidx_raw.reserve_exact(order.len() * consts::TIDX_RECORD_SIZE as usize);
        let mut max_level = 0u16;
        for &id in &order {
            let n = &self.nodes[id];
            let kids = &self.child_ids[n.child_start as usize..][..n.child_count as usize];
            let first_child = if kids.is_empty() {
                format::NO_CHILD
            } else {
                let f = pos_of[kids[0] as usize];
                for (a, b) in kids.iter().zip(kids.iter().skip(1)) {
                    debug_assert_eq!(
                        pos_of[*b as usize],
                        pos_of[*a as usize] + 1,
                        "children not contiguous"
                    );
                }
                f
            };
            let level = n.level;
            max_level = max_level.max(level);
            TileRecord {
                offset: n.offset,
                length: n.length,
                raw_length: n.raw_length,
                kind: n.kind,
                encoding: n.encoding,
                level,
                first_child,
                child_count: n.child_count,
                grid_w: n.grid_w,
                grid_h: n.grid_h,
                mz_min: n.mz_min,
                mz_max: n.mz_max,
                rt_min: n.rt_min,
                rt_max: n.rt_max,
                max_intensity: n.max_intensity,
                n_points: n.n_points,
            }
            .encode_into(&mut tidx_raw);
        }

        let spectrum_mode = match (self.any_profile, self.any_centroid) {
            (true, false) => MetaMode::Profile,
            (false, true) => MetaMode::Centroid,
            _ => MetaMode::Mixed,
        };
        let gap_mz = self.gap_mz(spectrum_mode);

        // MS2 plan 1.4/1.8: META additions (all optional keys).
        let (hint_range, hint_planned) = self.source.acquisition_hint();
        let acquisition = MetaAcquisition {
            status: "complete".to_string(),
            scan_range: hint_range.or(self.ms1_first_window),
            planned_rt_max: hint_planned,
        };
        let ms1_selection = if self.ms1_skipped > 0 {
            let mut by_count: Vec<(&String, u64)> =
                self.ms1_others.iter().map(|(k, v)| (k, *v)).collect();
            by_count.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
            let others: BTreeMap<String, u64> = by_count
                .into_iter()
                .take(10)
                .map(|(k, c)| (k.clone(), c))
                .collect();
            Some(MetaMs1Selection {
                key: self.ms1_key.clone().unwrap_or_default(),
                kept: self.ms1_kept,
                skipped: self.ms1_skipped,
                others,
            })
        } else {
            None
        };
        let ms2_meta = if !self.m2ix.is_empty() {
            Some(MetaMs2 {
                acquisition: self.ms2_decided.unwrap_or(Ms2Acquisition::Unknown),
                peaks: match self.options.ms2 {
                    Ms2Mode::Off => Ms2PeaksMode::Off,
                    Ms2Mode::Top(_) => Ms2PeaksMode::Top,
                    Ms2Mode::All => Ms2PeaksMode::All,
                },
                top_n: self.ms2_top_n(),
                window_mz: consts::MS2_WINDOW_MZ,
                spectra: self.m2ix.len() as u64,
                peaks_source: self.ms2_peaks_source,
                peaks_stored: self.ms2_peaks_stored,
            })
        } else {
            None
        };

        let storage = if payload_encoding(&self.options) == format::ENCODING_PACK {
            Some(match self.options.intensity {
                pack::IntensityStorage::Log { rel_error } => MetaStorage {
                    losstype: "scheme1".to_string(),
                    intensity_rel_error: Some(rel_error),
                    mz: "lossless".to_string(),
                    grid: "log16".to_string(),
                },
                pack::IntensityStorage::Lossless => MetaStorage {
                    losstype: "none".to_string(),
                    intensity_rel_error: None,
                    mz: "lossless".to_string(),
                    grid: "log16".to_string(),
                },
            })
        } else {
            None
        };

        let mobx_len = self
            .mobx
            .partition_point(|r| (r.scan_id as usize) < self.scans.len());
        let has_mob = mobx_len > 0;
        let (mobility_meta, moim_raw, mobx_raw) = if has_mob {
            let info = self.source.mobility_info().ok_or_else(|| {
                BuildError::Source("mobility blocks without mobility_info".into())
            })?;
            let mobx_slice = &self.mobx[..mobx_len];
            let one_over_k0_min = info
                .one_over_k0
                .iter()
                .copied()
                .fold(f64::INFINITY, f64::min);
            let one_over_k0_max = info
                .one_over_k0
                .iter()
                .copied()
                .fold(f64::NEG_INFINITY, f64::max);
            let meta_mob = MetaMobility {
                source: info.source,
                scan_count: info.scan_count,
                frame_count: mobx_slice.len() as u32,
                point_count: mobx_slice.iter().map(|r| u64::from(r.n_points)).sum(),
                mz_model: format::MzModel {
                    kind: "sqrt-linear".to_string(),
                    intercept: info.mz_intercept,
                    slope: info.mz_slope,
                },
                one_over_k0_min,
                one_over_k0_max,
                ms2_frames_skipped: info.ms2_frames_skipped,
            };
            (
                Some(meta_mob),
                format::encode_moim(&info.one_over_k0),
                format::encode_mobx(mobx_slice),
            )
        } else {
            (None, Vec::new(), Vec::new())
        };

        let meta = Meta {
            storage,
            mobility: mobility_meta,

            format_version: consts::FORMAT_VERSION,
            builder: format!("lcms-core {}", env!("CARGO_PKG_VERSION")),
            source: MetaSource {
                name: self.options.source_name.clone(),
                size_bytes: self.options.source_size_bytes,
            },
            options: MetaOptions {
                min_intensity: self.options.min_intensity,
                ms_level: 1,
            },
            faithful: !self.dropped_points,
            spectrum_mode,
            mz_min: self.mz_min,
            mz_max: self.mz_max,
            rt_min: self.rt_min,
            rt_max: self.last_rt_end,
            intensity_max: self.intensity_max,
            scan_count: self.scans.len() as u64,
            // D5: a provisional tail only counts scans/tiles that are on disk
            point_count: if complete {
                self.point_count
            } else {
                self.written_point_count
            },
            grid_w: self.options.grid_w as u32,
            grid_h: self.options.grid_h as u32,
            leaf_max_points: self.options.leaf_max_points as u32,
            gap_mz,
            acquisition: Some(acquisition),
            ms1_selection,
            ms2: ms2_meta,
            provisional: if complete {
                None
            } else {
                Some(ProvisionalInfo {
                    bytes_consumed: self.source.bytes_consumed(),
                    source_size_bytes: self.options.source_size_bytes,
                })
            },
        };

        // tail sections
        let mut sids_sorted = self.sids.clone();
        sids_sorted.sort_unstable_by_key(|s| s.spectrum_index);
        let windows = self.ms2_window_table();
        let meta_bytes = meta.encode()?;
        let sids_raw = format::encode_sids(&sids_sorted);
        let m2ix_raw = format::encode_m2ix(&self.m2ix);
        let m2wn_raw = format::encode_m2wn(&windows);
        let m2bk_raw = format::encode_m2bk(&self.m2bk);
        let tc = Timer::start();
        let tidx_z = format::compress(&tidx_raw);
        let scan_raw = format::encode_scans(&self.scans);
        let scan_z = format::compress(&scan_raw);
        let sids_z = format::compress(&sids_raw);
        let m2ix_z = format::compress(&m2ix_raw);
        let m2wn_z = format::compress(&m2wn_raw);
        let m2bk_z = format::compress(&m2bk_raw);
        let moim_z = if has_mob {
            format::compress(&moim_raw)
        } else {
            Vec::new()
        };
        let mobx_z = if has_mob {
            format::compress(&mobx_raw)
        } else {
            Vec::new()
        };
        self.t_compress_s += tc.elapsed();

        let tail_offset = self.payload_pos;
        let mut pos = tail_offset;
        let tw = Timer::start();
        self.sink.write_at(pos, &meta_bytes)?;
        let mut dir = vec![
            DirEntry {
                tag: TAG_META,
                encoding: ENCODING_RAW,
                offset: pos,
                length: meta_bytes.len() as u64,
                raw_length: meta_bytes.len() as u64,
            },
            DirEntry {
                tag: TAG_TIDX,
                encoding: ENCODING_ZLIB,
                offset: pos + meta_bytes.len() as u64,
                length: tidx_z.len() as u64,
                raw_length: tidx_raw.len() as u64,
            },
            DirEntry {
                tag: TAG_SCAN,
                encoding: ENCODING_ZLIB,
                offset: pos + meta_bytes.len() as u64 + tidx_z.len() as u64,
                length: scan_z.len() as u64,
                raw_length: scan_raw.len() as u64,
            },
        ];
        pos += meta_bytes.len() as u64;
        self.sink.write_at(pos, &tidx_z)?;
        pos += tidx_z.len() as u64;
        self.sink.write_at(pos, &scan_z)?;
        self.t_write_s += tw.elapsed();
        pos += scan_z.len() as u64;
        // MS2 plan 1.5: SIDS, M2IX, M2WN, M2BK after SCAN, before SRCM; only
        // when they hold anything (files without MS2 stay as before).
        let mut extra: Vec<([u8; 4], &[u8], &[u8])> = Vec::new();
        if !sids_sorted.is_empty() {
            extra.push((TAG_SIDS, &sids_z, &sids_raw));
        }
        if !self.m2ix.is_empty() {
            extra.push((TAG_M2IX, &m2ix_z, &m2ix_raw));
        }
        if !windows.is_empty() {
            extra.push((TAG_M2WN, &m2wn_z, &m2wn_raw));
        }
        if !self.m2bk.is_empty() {
            extra.push((TAG_M2BK, &m2bk_z, &m2bk_raw));
        }
        if has_mob {
            extra.push((TAG_MOIM, &moim_z, &moim_raw));
            extra.push((TAG_MOBX, &mobx_z, &mobx_raw));
        }
        let tw2 = Timer::start();
        for (tag, z, raw) in &extra {
            self.sink.write_at(pos, z)?;
            dir.push(DirEntry {
                tag: *tag,
                encoding: ENCODING_ZLIB,
                offset: pos,
                length: z.len() as u64,
                raw_length: raw.len() as u64,
            });
            pos += z.len() as u64;
        }
        self.t_write_s += tw2.elapsed();
        // K2b part C: SRCM is written only in the final (complete) tail.
        if complete {
            if let Some(srcm) = &self.srcm {
                let entry = DirEntry {
                    tag: format::TAG_SRCM,
                    encoding: ENCODING_RAW,
                    offset: pos,
                    length: srcm.len() as u64,
                    raw_length: srcm.len() as u64,
                };
                self.sink.write_at(pos, srcm)?;
                pos += srcm.len() as u64;
                dir.push(entry);
            }
        }
        let dir_bytes = format::encode_dir(&dir);
        let directory_offset = pos;
        self.sink.write_at(directory_offset, &dir_bytes)?;
        let file_length = directory_offset + dir_bytes.len() as u64;

        let header = Header {
            version: consts::FORMAT_VERSION,
            minor_version: consts::FORMAT_MINOR,
            header_size: consts::HEADER_SIZE as u32,
            directory_offset,
            directory_length: dir_bytes.len() as u32,
            section_count: dir.len() as u32,
            file_length,
            flags: if complete { FLAG_BUILD_COMPLETE } else { 0 },
            tail_offset,
            generation: self.generation,
            dir_crc32: format::crc32(&dir_bytes),
        };
        self.sink.write_at(0, &header.encode())?;

        Ok((tail_offset, file_length, order.len() as u64))
    }

    /// D5: write a provisional tail and header at the current end of the payload.
    /// The next strip's payloads overwrite this provisional tail (D5), so tile
    /// payload offsets never move and the final file stays byte-identical to an
    /// uncheckpointed build. `tail_offset`/`file_length` in the header always
    /// describe the newest tail a reader should use.
    pub(super) fn checkpoint(&mut self) -> Result<CheckpointInfo, BuildError> {
        let root_ids: Vec<usize> = self.roots.iter().map(|r| r.node).collect();
        let (tail_offset, file_length, tile_count) = self.write_tail(&root_ids, false)?;
        Ok(CheckpointInfo {
            tail_offset,
            file_length,
            scan_count: self.scans.len() as u64,
            tile_count,
        })
    }

    pub(super) fn finish(&mut self) -> Result<BuildSummary, BuildError> {
        if self.scans.is_empty() || self.point_count == 0 {
            return Err(BuildError::NoMs1Data);
        }
        if !self.mobx.is_empty() && self.source.mobility_info().is_none() {
            return Err(BuildError::Source(
                "mobility blocks without mobility_info".into(),
            ));
        }
        // MS2 plan 1.5: the last open peak block closes in finish().
        self.finish_ms2_input()?;
        // K2b part C: ask the source for its metadata once. Never fail the
        // build over it: text that is not a JSON object is skipped.
        self.srcm = None;
        if let Some(md) = self.source.source_metadata() {
            let ok = serde_json::from_str::<serde_json::Value>(&md)
                .map(|v| v.is_object())
                .unwrap_or(false);
            if ok {
                self.srcm = Some(md.into_bytes());
            } else {
                self.srcm_invalid = true;
            }
        }
        self.merge_roots()?;
        let root_ids: Vec<usize> = self.roots.iter().map(|r| r.node).collect();
        let grid_tiles = self
            .nodes
            .iter()
            .filter(|n| n.kind == TILE_KIND_GRID)
            .count() as u64;
        let exact_tiles = self.nodes.len() as u64 - grid_tiles;
        let (_tail_offset, file_length, tile_count) = self.write_tail(&root_ids, true)?;
        self.sink.truncate(file_length)?;

        Ok(BuildSummary {
            scan_count: self.scans.len() as u64,
            point_count: self.point_count,
            tile_count,
            root_count: self.roots.len() as u64,
            grid_tiles,
            exact_tiles,
            max_level: self.nodes.iter().map(|n| n.level).max().unwrap_or(0),
            file_length,
            faithful: !self.dropped_points,
            srcm_invalid: self.srcm_invalid,
            timing: BuildTiming {
                read_s: self.t_read_s,
                tiles_s: self.t_tiles_s,
                compress_s: self.t_compress_s,
                write_s: self.t_write_s,
            },
            ms2_spectra: self.m2ix.len() as u64,
            ms2_blocks: self.m2bk.len() as u64,
            ms3plus: self.ms3plus_seen,
            ms1_skipped: self.ms1_skipped,
            ms2_bare: self.ms2_bare_seen,
        })
    }

    fn gap_mz(&self, mode: MetaMode) -> f64 {
        if mode == MetaMode::Centroid || self.gap_samples.is_empty() {
            return 0.0;
        }
        let mut s = self.gap_samples.clone();
        s.sort_by(|a, b| a.total_cmp(b));
        let median = s[s.len() / 2] as f64;
        5.0 * median
    }
}

/// root hi = strip mz_max + a tiny epsilon so the last point is strictly inside
fn root_hi(lo: f64, hi: f64) -> f64 {
    let span = (hi - lo).max(1.0);
    hi + span * 1e-9
}
