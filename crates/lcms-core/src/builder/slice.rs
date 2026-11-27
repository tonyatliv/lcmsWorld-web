// One m/z slice of a strip: grid and exact tiles and their payload encoding.

use super::*;

/// PLAN_COMPRESS 1.2: encoding 2 for tiles and MS2 blocks unless the
/// test-only override asks for the old encoding 1.
pub(super) fn payload_encoding(options: &BuilderOptions) -> u8 {
    options.encoding_override.unwrap_or(format::ENCODING_PACK)
}

pub(super) fn grid_payload(options: &BuilderOptions, tile: &GridTile) -> (Vec<u8>, u8) {
    if payload_encoding(options) == format::ENCODING_PACK {
        (format::encode_grid_packed(tile), format::ENCODING_PACK)
    } else {
        (tile.encode(), 1)
    }
}

fn exact_payload(options: &BuilderOptions, tile: &ExactTile) -> (Vec<u8>, u8) {
    if payload_encoding(options) == format::ENCODING_PACK {
        (
            format::encode_exact_packed(tile, options.intensity),
            format::ENCODING_PACK,
        )
    } else {
        (tile.encode(), 1)
    }
}

/// K3 step 3: the context for building one strip slice without touching the
/// builder's shared state (only `&BuilderOptions`).
#[derive(Clone, Copy)]
pub(super) struct SliceCtx<'a> {
    pub(super) options: &'a BuilderOptions,
}

/// K3 step 3: the result of building one slice. Node indices (and child
/// indices) are local to the slice; `payloads[i]` is the already-compressed
/// payload of local node `i`; `offset` is left 0 for the merge step.
#[derive(Default)]
pub(super) struct SliceOutput {
    pub(super) nodes: Vec<NodeDraft>,
    /// Child-list arena for `nodes` (slice-local node ids).
    pub(super) child_ids: Vec<u32>,
    pub(super) payloads: Vec<Vec<u8>>,
    pub(super) root: Option<usize>,
    pub(super) rows: Vec<GridRow>,
}

pub(super) fn build_slice(
    ctx: &SliceCtx<'_>,
    strip: &[StripScan],
    base: u32,
    lo: f64,
    hi: f64,
) -> Result<SliceOutput, BuildError> {
    let mut out = SliceOutput::default();
    let range = NodeRange {
        s0: 0,
        s1: strip.len(),
        lo,
        hi,
    };
    out.root = ctx.build_node(strip, range, 0, base, &mut out)?;
    if out.root.is_some() {
        out.rows = ctx.grid_rows(strip, lo, hi);
    }
    Ok(out)
}

impl SliceCtx<'_> {
    /// Node recursion (B5 step 3). `base` is the scan-table index of strip scan 0.
    fn build_node(
        &self,
        strip: &[StripScan],
        r: NodeRange,
        depth: u16,
        base: u32,
        out: &mut SliceOutput,
    ) -> Result<Option<usize>, BuildError> {
        let (s0, s1, lo, hi) = (r.s0, r.s1, r.lo, r.hi);
        // point sub-ranges inside [lo, hi) by binary search
        let mut ranges: Vec<(usize, usize)> = Vec::with_capacity(s1 - s0);
        let mut n: usize = 0;
        for ss in &strip[s0..s1] {
            let a = ss.mz.partition_point(|x| *x < lo);
            let b = ss.mz.partition_point(|x| *x < hi);
            ranges.push((a, b));
            n += b - a;
        }
        if n == 0 {
            return Ok(None);
        }
        if n <= self.options.leaf_max_points || depth >= self.options.max_depth {
            return Ok(Some(self.write_exact(strip, &ranges, s0, base, out)?));
        }
        let id = self.write_grid(strip, &ranges, r, n, out)?;
        // PLAN_FIX4 H1: split in two, along the axis on which this tile's grid merges
        // the most data. time_merge = scans per grid row; mz_merge = points per scan
        // per grid column. Each level therefore doubles the resolution of the coarser
        // axis: many gentle levels of detail instead of a few 4x4 jumps.
        let count = s1 - s0;
        let rows = (self.options.grid_h as usize).min(count).max(1);
        let time_merge = count as f64 / rows as f64;
        let mz_merge = (n as f64 / count as f64) / self.options.grid_w as f64;
        let (st, sm): (usize, usize) = if count >= 2 && time_merge > mz_merge {
            (2, 1)
        } else {
            (1, 2)
        };
        let mut children = Vec::new();
        for t in 0..st {
            let a = s0 + (count * t) / st;
            let b = s0 + (count * (t + 1)) / st;
            for m in 0..sm {
                let mlo = lo + (hi - lo) * (m as f64) / (sm as f64);
                let mhi = lo + (hi - lo) * ((m + 1) as f64) / (sm as f64);
                let child = NodeRange {
                    s0: a,
                    s1: b,
                    lo: mlo,
                    hi: mhi,
                };
                if let Some(c) = self.build_node(strip, child, depth + 1, base, out)? {
                    children.push(c);
                }
            }
        }
        out.nodes[id].child_start = out.child_ids.len() as u32;
        out.nodes[id].child_count = children.len() as u16;
        out.child_ids.extend(children.iter().map(|c| *c as u32));
        Ok(Some(id))
    }

    fn write_grid(
        &self,
        strip: &[StripScan],
        ranges: &[(usize, usize)],
        r: NodeRange,
        n: usize,
        out: &mut SliceOutput,
    ) -> Result<usize, BuildError> {
        let (s0, s1, lo, hi) = (r.s0, r.s1, r.lo, r.hi);
        let w = self.options.grid_w as usize;
        let h = self.options.grid_h as usize;
        let count = s1 - s0;
        let h = h.min(count).max(1);
        let mut values = vec![0.0f32; w * h];
        let mut row_rt = vec![0.0f32; h];
        let rt_min = strip[s0].rt;
        let d = (hi - lo) / (w as f64);
        for r in 0..h {
            let a = s0 + (count * r) / h;
            let b = s0 + (count * (r + 1)) / h;
            for (i, ss) in strip[a..b].iter().enumerate() {
                let gi = (a - s0) + i;
                for p in ranges[gi].0..ranges[gi].1 {
                    let col = (((ss.mz[p] - lo) / d) as usize).min(w - 1);
                    let v = ss.intensity[p];
                    let cell = &mut values[r * w + col];
                    if v > *cell {
                        *cell = v;
                    }
                }
            }
            row_rt[r] = ((strip[a].rt + strip[b - 1].rt_end) * 0.5 - rt_min) as f32;
        }
        let tile = GridTile::new(self.options.grid_w, h as u16, row_rt, values.clone())?;
        let (raw, enc) = grid_payload(self.options, &tile);
        let z = format::compress(&raw);
        let length = z.len() as u32;
        let raw_length = raw.len() as u32;
        out.payloads.push(z);
        let max_intensity = values.iter().fold(0.0f32, |a, &b| a.max(b));
        out.nodes.push(NodeDraft {
            kind: TILE_KIND_GRID,
            mz_min: lo,
            mz_max: hi,
            rt_min,
            rt_max: strip[s1 - 1].rt_end,
            max_intensity,
            n_points: n as u32,
            grid_w: self.options.grid_w,
            grid_h: h as u16,
            offset: 0, // assigned at merge time
            length,
            raw_length,
            encoding: enc,
            child_start: 0,
            child_count: 0,
            level: 0,
        });
        Ok(out.nodes.len() - 1)
    }

    fn write_exact(
        &self,
        strip: &[StripScan],
        ranges: &[(usize, usize)],
        s0: usize,
        base: u32,
        out: &mut SliceOutput,
    ) -> Result<usize, BuildError> {
        let mut scans = Vec::new();
        let mut mz = Vec::new();
        let mut intensity = Vec::new();
        let mut ghost_mz = Vec::new();
        let mut ghost_intensity = Vec::new();
        for (i, (a, b)) in ranges.iter().enumerate() {
            if a == b {
                continue;
            }
            scans.push(ExactScan {
                scan_id: base + (s0 + i) as u32,
                point_offset: mz.len() as u32,
                point_count: (b - a) as u32,
            });
            let ss = &strip[s0 + i];
            mz.extend_from_slice(&ss.mz[*a..*b]);
            intensity.extend_from_slice(&ss.intensity[*a..*b]);
            // E3 ghost: the next point of this scan beyond the tile, if any
            if *b < ss.mz.len() {
                ghost_mz.push(ss.mz[*b]);
                ghost_intensity.push(ss.intensity[*b]);
            } else {
                ghost_mz.push(f64::NAN);
                ghost_intensity.push(0.0);
            }
        }
        let tile = ExactTile {
            scans,
            mz,
            intensity,
            ghost_mz,
            ghost_intensity,
        };
        let (raw, enc) = exact_payload(self.options, &tile);
        let z = format::compress(&raw);
        let length = z.len() as u32;
        let raw_length = raw.len() as u32;
        out.payloads.push(z);
        let max_intensity = tile.intensity.iter().copied().fold(0.0f32, f32::max);
        let first_scan = s0
            + ranges
                .iter()
                .position(|(a, b)| a != b)
                .expect("points exist");
        let last_scan = s0
            + ranges
                .iter()
                .rposition(|(a, b)| a != b)
                .expect("points exist");
        // bbox m/z spans every point in the tile (scans may cover different
        // sub-ranges, so the arrays are not globally sorted)
        let mz_lo = tile.mz.iter().copied().fold(f64::INFINITY, f64::min);
        let mz_hi = tile.mz.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        out.nodes.push(NodeDraft {
            kind: TILE_KIND_EXACT,
            mz_min: mz_lo,
            mz_max: mz_hi,
            rt_min: strip[first_scan].rt,
            rt_max: strip[last_scan].rt_end,
            max_intensity,
            n_points: tile.scans.iter().map(|s| s.point_count).sum(),
            grid_w: 0,
            grid_h: 0,
            offset: 0, // assigned at merge time
            length,
            raw_length,
            encoding: enc,
            child_start: 0,
            child_count: 0,
            level: 0,
        });
        Ok(out.nodes.len() - 1)
    }

    /// Grid rows for a strip root (used by the root pyramid). Recomputed from the
    /// strip; only one row set per strip is ever in memory (B5 step 5).
    fn grid_rows(&self, strip: &[StripScan], lo: f64, hi: f64) -> Vec<GridRow> {
        let w = self.options.grid_w as usize;
        let count = strip.len();
        let h = (self.options.grid_h as usize).min(count).max(1);
        let d = (hi - lo) / (w as f64);
        let mut ranges: Vec<(usize, usize)> = Vec::with_capacity(count);
        for ss in strip {
            let a = ss.mz.partition_point(|x| *x < lo);
            let b = ss.mz.partition_point(|x| *x < hi);
            ranges.push((a, b));
        }
        let mut rows = Vec::with_capacity(h);
        for r in 0..h {
            let a = (count * r) / h;
            let b = (count * (r + 1)) / h;
            let mut vals = vec![0.0f32; w];
            for i in a..b {
                for p in ranges[i].0..ranges[i].1 {
                    let col = (((strip[i].mz[p] - lo) / d) as usize).min(w - 1);
                    if strip[i].intensity[p] > vals[col] {
                        vals[col] = strip[i].intensity[p];
                    }
                }
            }
            rows.push(GridRow {
                start: strip[a].rt,
                end: strip[b - 1].rt_end,
                vals,
            });
        }
        rows
    }
}
