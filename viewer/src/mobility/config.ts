export const MOBILITY_CONFIG = {
  cacheFrames: 32,
  frameChoices: [1, 3, 5, 9] as const,
  groupChoices: [1, 2, 4, 8, 16] as const,
  /** "m/z binning": TOF bins summed into one drawn point. In one scan a peak is
   * usually a single TOF bin with no neighbours (measured on the dia run), so the
   * view shows separate spikes; summing neighbouring bins joins them. */
  mzBinChoices: [1, 2, 4, 8, 16, 32] as const,
  zeroGapBins: 1.5,
  sizePresets: [0.25, 0.5, 0.75] as const,
  fracMin: 0.15,
  fracMax: 0.85,
};
