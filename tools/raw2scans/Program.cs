// raw2scans: Thermo .raw -> scan stream (PLAN_SERVER.md K4).
// Writes the scan stream (PLAN_SERVER.md 1.4) to standard output; all messages
// go to standard error. Exit 0 on success, 1 on any error.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text.Json;
using ThermoFisher.CommonCore.Data;
using ThermoFisher.CommonCore.Data.Business;
using ThermoFisher.CommonCore.Data.FilterEnums;
using ThermoFisher.CommonCore.Data.Interfaces;
using ThermoFisher.CommonCore.RawFileReader;

namespace Raw2Scans
{
    internal static class Program
    {
        // Record tags as u32 values (written little-endian, see scanstream.rs).
        private const uint TagMeta = 0x4154_454D; // "META"
        private const uint TagScan = 0x4E41_4353; // "SCAN"
        private const uint TagEnd = 0x2044_4E45; // "END "

        private static int Main(string[] args)
        {
            if (!BitConverter.IsLittleEndian)
            {
                Console.Error.WriteLine("raw2scans: this program requires a little-endian machine");
                return 1;
            }

            if (args.Length != 1)
            {
                Console.Error.WriteLine("usage: raw2scans <file.raw>");
                return 1;
            }

            try
            {
                return Run(args[0]);
            }
            catch (Exception e)
            {
                Console.Error.WriteLine("raw2scans: " + e.Message);
                return 1;
            }
        }

        private static int Run(string path)
        {
            if (!File.Exists(path))
            {
                Console.Error.WriteLine("raw2scans: no such file: " + path);
                return 1;
            }

            var rawFile = RawFileReaderAdapter.FileFactory(path);
            if (rawFile is null)
            {
                Console.Error.WriteLine("raw2scans: FileFactory returned null for " + path);
                return 1;
            }

            if (!rawFile.IsOpen || rawFile.IsError)
            {
                Console.Error.WriteLine("raw2scans: cannot open RAW file (error: " + rawFile.FileError + ")");
                rawFile.Dispose();
                return 1;
            }

            if (rawFile.InAcquisition)
            {
                Console.Error.WriteLine("raw2scans: RAW file is still being acquired: " + path);
                rawFile.Dispose();
                return 1;
            }

            rawFile.SelectInstrument(Device.MS, 1);

            int firstScan = rawFile.RunHeaderEx.FirstSpectrum;
            int lastScan = rawFile.RunHeaderEx.LastSpectrum;

            // Pass 1: count the MS1 scans so the header can carry expected_scans.
            int ms1Scans = 0;
            for (int n = firstScan; n <= lastScan; n++)
            {
                var filter = rawFile.GetFilterForScanNumber(n);
                if (filter != null && filter.MSOrder == MSOrderType.Ms)
                {
                    ms1Scans++;
                }
            }

            Console.Error.WriteLine("raw2scans: " + Path.GetFileName(path) + ", scans " + firstScan +
                                    "-" + lastScan + ", MS1 scans " + ms1Scans);

            using var stdout = new BufferedStream(Console.OpenStandardOutput(), 1 << 20);

            // Stream header (24 bytes).
            stdout.Write(System.Text.Encoding.ASCII.GetBytes("LCMSSCAN"));
            WriteU32(stdout, 1); // version
            WriteU32(stdout, 0); // flags
            WriteU64(stdout, (ulong)ms1Scans);

            // META record (source metadata JSON).
            var metaBytes = JsonSerializer.SerializeToUtf8Bytes(BuildMeta(rawFile, path, firstScan, lastScan, ms1Scans));
            WriteU32(stdout, TagMeta);
            WriteU32(stdout, (uint)metaBytes.Length);
            stdout.Write(metaBytes);

            // Pass 2: write each MS1 scan as a SCAN record.
            int written = 0;
            int skipped = 0;
            double prevRt = double.NegativeInfinity;
            for (int n = firstScan; n <= lastScan; n++)
            {
                var filter = rawFile.GetFilterForScanNumber(n);
                if (filter == null || filter.MSOrder != MSOrderType.Ms)
                {
                    continue;
                }

                double rtSeconds = rawFile.RetentionTimeFromScanNumber(n) * 60.0;
                var stats = rawFile.GetScanStatsForScanNumber(n);

                double[] mz;
                double[] inten;
                uint mode;
                if (stats.IsCentroidScan && stats.SpectrumPacketType == SpectrumPacketType.FtCentroid)
                {
                    var cs = rawFile.GetCentroidStream(n, false);
                    mz = cs.Masses;
                    inten = cs.Intensities;
                    mode = 1;
                }
                else
                {
                    var seg = rawFile.GetSegmentedScanFromScanNumber(n, stats);
                    mz = seg.Positions;
                    inten = seg.Intensities;
                    mode = stats.IsCentroidScan ? 1u : 0u;
                }

                // Drop an exactly-zero intensity only when both neighbours are also
                // zero: keeps one zero on each side of a peak, drops runs of zeros.
                int keepCount = 0;
                if (mz.Length > 0)
                {
                    var keep = new bool[mz.Length];
                    keep[0] = true;
                    keep[^1] = true;
                    for (int i = 1; i < mz.Length - 1; i++)
                    {
                        keep[i] = !(inten[i] == 0.0 && inten[i - 1] == 0.0 && inten[i + 1] == 0.0);
                    }

                    for (int i = 0; i < keep.Length; i++)
                    {
                        if (keep[i])
                        {
                            keepCount++;
                        }
                    }

                    if (keepCount != mz.Length)
                    {
                        var mz2 = new double[keepCount];
                        var in2 = new double[keepCount];
                        int j = 0;
                        for (int i = 0; i < keep.Length; i++)
                        {
                            if (keep[i])
                            {
                                mz2[j] = mz[i];
                                in2[j] = inten[i];
                                j++;
                            }
                        }

                        mz = mz2;
                        inten = in2;
                    }
                }

                // The RAW file orders scans by number; RT is normally increasing. If it
                // is not strictly increasing the viewer's time axis breaks, so skip it.
                if (!(rtSeconds > prevRt))
                {
                    skipped++;
                    continue;
                }

                prevRt = rtSeconds;

                WriteU32(stdout, TagScan);
                WriteU32(stdout, (uint)(n - firstScan)); // spectrum_index
                WriteF64(stdout, rtSeconds);
                WriteU32(stdout, mode);
                WriteU32(stdout, (uint)mz.Length);
                stdout.Write(MemoryMarshal.AsBytes(mz.AsSpan())); // n x f64
                var inten32 = new float[inten.Length];
                for (int i = 0; i < inten.Length; i++)
                {
                    inten32[i] = (float)inten[i];
                }

                stdout.Write(MemoryMarshal.AsBytes(inten32.AsSpan())); // n x f32
                written++;
            }

            // End record.
            WriteU32(stdout, TagEnd);
            WriteU64(stdout, (ulong)written);
            stdout.Flush();

            if (skipped > 0)
            {
                Console.Error.WriteLine("raw2scans: warning: skipped " + skipped +
                                        " MS1 scan(s) whose retention time was not later than the previous scan");
            }

            Console.Error.WriteLine("raw2scans: wrote " + written + " scans");
            return 0;
        }

        // The META JSON (PLAN_SERVER.md 1.4 step 3). Keys whose value is empty or
        // whose accessor throws are left out.
        private static Dictionary<string, object> BuildMeta(
            IRawDataPlus rawFile, string path, int firstScan, int lastScan, int ms1Scans)
        {
            var meta = new Dictionary<string, object>
            {
                ["source_format"] = "thermo-raw",
                ["file_name"] = Path.GetFileName(path),
            };

            var instrument = rawFile.GetInstrumentData();
            Add(meta, "instrument_model", instrument?.Model);
            Add(meta, "instrument_name", instrument?.Name);
            Add(meta, "serial_number", instrument?.SerialNumber);
            Add(meta, "software_version", instrument?.SoftwareVersion);
            Add(meta, "hardware_version", instrument?.HardwareVersion);

            AddDate(meta, "creation_date", rawFile.FileHeader?.CreationDate);
            Add(meta, "who_created", rawFile.FileHeader?.WhoCreatedId);
            AddNum(meta, "file_revision", rawFile.FileHeader?.Revision);

            var sample = rawFile.SampleInformation;
            Add(meta, "sample_name", sample?.SampleName);
            Add(meta, "sample_id", sample?.SampleId);
            Add(meta, "comment", sample?.Comment);
            Add(meta, "vial", sample?.Vial);
            AddNum(meta, "injection_volume", sample?.InjectionVolume);
            Add(meta, "instrument_method_file", sample?.InstrumentMethodFile);

            var run = rawFile.RunHeaderEx;
            AddNum(meta, "first_scan", firstScan);
            AddNum(meta, "last_scan", lastScan);
            AddNum(meta, "start_time", run?.StartTime);
            AddNum(meta, "end_time", run?.EndTime);
            AddNum(meta, "low_mass", run?.LowMass);
            AddNum(meta, "high_mass", run?.HighMass);

            AddNum(meta, "ms1_scans", ms1Scans);

            var version = typeof(RawFileReaderAdapter).Assembly.GetName().Version?.ToString();
            Add(meta, "raw_file_reader_version", version);

            return meta;
        }

        private static void Add(Dictionary<string, object> meta, string key, string? value)
        {
            if (!string.IsNullOrWhiteSpace(value))
            {
                meta[key] = value;
            }
        }

        private static void AddNum(Dictionary<string, object> meta, string key, double? value)
        {
            if (value.HasValue && !double.IsNaN(value.Value))
            {
                meta[key] = value.Value;
            }
        }

        private static void AddNum(Dictionary<string, object> meta, string key, int? value)
        {
            if (value.HasValue)
            {
                meta[key] = value.Value;
            }
        }

        private static void AddDate(Dictionary<string, object> meta, string key, DateTime? value)
        {
            if (value.HasValue && value.Value != default)
            {
                meta[key] = value.Value.ToString("O");
            }
        }

        private static void AddNum(Dictionary<string, object> meta, string key, int value)
        {
            meta[key] = value;
        }

        private static void WriteU32(Stream s, uint v)
        {
            Span<byte> b = stackalloc byte[4];
            BitConverter.TryWriteBytes(b, v);
            s.Write(b);
        }

        private static void WriteU64(Stream s, ulong v)
        {
            Span<byte> b = stackalloc byte[8];
            BitConverter.TryWriteBytes(b, v);
            s.Write(b);
        }

        private static void WriteF64(Stream s, double v)
        {
            Span<byte> b = stackalloc byte[8];
            BitConverter.TryWriteBytes(b, v);
            s.Write(b);
        }
    }
}
