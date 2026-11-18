// raw2scans: Thermo .raw -> scan stream (PLAN_SERVER.md K4, MS2 plan C5).
// Writes the scan stream v2 (PLAN_MS2_CONVERT.md 1.10) to standard output; all
// messages go to standard error. Exit 0 on success, 1 on any error.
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
        private const uint TagMs2 = 0x2032_534D; // "MS2 "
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

            // Pass 1 (C5): count MS1, MS2 and higher-order scans.
            int ms1Scans = 0;
            int ms2Scans = 0;
            int ms3plusScans = 0;
            for (int n = firstScan; n <= lastScan; n++)
            {
                var filter = rawFile.GetFilterForScanNumber(n);
                if (filter == null)
                {
                    continue;
                }

                switch (filter.MSOrder)
                {
                    case MSOrderType.Ms:
                        ms1Scans++;
                        break;
                    case MSOrderType.Ms2:
                        ms2Scans++;
                        break;
                    default:
                        ms3plusScans++;
                        break;
                }
            }

            Console.Error.WriteLine("raw2scans: " + Path.GetFileName(path) + ", scans " + firstScan +
                                    "-" + lastScan + ", MS1 scans " + ms1Scans + ", MS2 scans " + ms2Scans +
                                    ", MS3+ scans " + ms3plusScans);

            using var stdout = new BufferedStream(Console.OpenStandardOutput(), 1 << 20);

            // Stream header (24 bytes), version 2 (1.10).
            stdout.Write(System.Text.Encoding.ASCII.GetBytes("LCMSSCAN"));
            WriteU32(stdout, 2); // version
            WriteU32(stdout, ms2Scans + ms3plusScans > 0 ? 1u : 0u); // flags bit0 = has MS2
            WriteU64(stdout, (ulong)(ms1Scans + ms2Scans + ms3plusScans)); // expected_scans

            // META record (source metadata JSON, 1.10: scan_range / planned_rt_max).
            var meta = BuildMeta(rawFile, path, firstScan, lastScan, ms1Scans, ms2Scans);
            AddScanRange(meta, rawFile, firstScan, lastScan);
            var expectedRunTime = rawFile.RunHeaderEx?.ExpectedRunTime ?? 0.0;
            if (expectedRunTime > 0.0)
            {
                meta["planned_rt_max"] = expectedRunTime * 60.0;
            }

            var metaBytes = JsonSerializer.SerializeToUtf8Bytes(meta);
            WriteU32(stdout, TagMeta);
            WriteU32(stdout, (uint)metaBytes.Length);
            stdout.Write(metaBytes);

            // Pass 2: write every MS1 scan as a SCAN record and every MS2 or
            // higher-order scan as an MS2 record (C5, 1.10).
            int writtenMs1 = 0;
            int writtenMs2plus = 0;
            int skippedMs1 = 0;
            int ms2RtBackwards = 0;
            double prevRt = double.NegativeInfinity;
            long lastMs1Index = -1; // spectrum_index of the last written MS1
            for (int n = firstScan; n <= lastScan; n++)
            {
                var filter = rawFile.GetFilterForScanNumber(n);
                if (filter == null)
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
                    if (cs?.Masses is { Length: > 0 })
                    {
                        mz = cs.Masses;
                        inten = cs.Intensities ?? Array.Empty<double>();
                        mode = 1;
                    }
                    else
                    {
                        var seg = rawFile.GetSegmentedScanFromScanNumber(n, stats);
                        mz = seg.Positions ?? Array.Empty<double>();
                        inten = seg.Intensities ?? Array.Empty<double>();
                        mode = stats.IsCentroidScan ? 1u : 0u;
                    }
                }
                else
                {
                    var seg = rawFile.GetSegmentedScanFromScanNumber(n, stats);
                    mz = seg.Positions ?? Array.Empty<double>();
                    inten = seg.Intensities ?? Array.Empty<double>();
                    mode = stats.IsCentroidScan ? 1u : 0u;
                }

                DropRunOfZeros(ref mz, ref inten);

                if (filter.MSOrder == MSOrderType.Ms)
                {
                    // The MS1 strict-increasing-RT rule is unchanged (K4).
                    if (!(rtSeconds > prevRt))
                    {
                        skippedMs1++;
                        continue;
                    }

                    prevRt = rtSeconds;

                    WriteU32(stdout, TagScan);
                    WriteU32(stdout, (uint)(n - firstScan)); // spectrum_index
                    WriteF64(stdout, rtSeconds);
                    WriteU32(stdout, mode);
                    WritePoints(stdout, mz, inten);
                    WriteString(stdout, NativeId(n));
                    WriteString(stdout, filter.ToString());
                    lastMs1Index = n - firstScan;
                    writtenMs1++;
                }
                else
                {
                    // 1.10: MS2 and higher orders; an MS2 whose RT goes backwards is
                    // still written (the builder sorts nothing).
                    if (!(rtSeconds > prevRt))
                    {
                        ms2RtBackwards++;
                    }

                    byte msLevel = filter.MSOrder switch
                    {
                        MSOrderType.Ms2 => 2,
                        MSOrderType.Ms3 => 3,
                        MSOrderType.Ms4 => 4,
                        MSOrderType.Ms5 => 5,
                        MSOrderType.Ms6 => 6,
                        MSOrderType.Ms7 => 7,
                        MSOrderType.Ms8 => 8,
                        MSOrderType.Ms9 => 9,
                        MSOrderType.Ms10 => 10,
                        _ => 2,
                    };

                    // Scan event and reaction: isolation target, width, collision energy.
                    double precursorTarget = double.NaN;
                    double isoLo = double.NaN;
                    double isoHi = double.NaN;
                    double collisionEnergy = double.NaN;
                    var scanEvent = rawFile.GetScanEventForScanNumber(n);
                    if (scanEvent != null && scanEvent.MassRangeCount > 0)
                    {
                        var reaction = scanEvent.GetReaction(0);
                        precursorTarget = reaction.PrecursorMass;
                        double halfWidth = reaction.IsolationWidth / 2.0;
                        if (double.IsFinite(precursorTarget))
                        {
                            isoLo = precursorTarget - halfWidth;
                            isoHi = precursorTarget + halfWidth;
                        }

                        collisionEnergy = reaction.CollisionEnergy;
                    }

                    // Trailer extras: monoisotopic m/z, charge, master (parent) scan.
                    double monoisotopic = 0.0;
                    long charge = 0;
                    long masterScan = 0;
                    // labels come from the header list; values in the same order
                    var headers = rawFile.GetTrailerExtraHeaderInformation();
                    var trailer = rawFile.GetTrailerExtraInformation(n)?.Values;
                    if (headers != null && trailer != null)
                    {
                        for (int i = 0; i < headers.Length && i < trailer.Length; i++)
                        {
                            switch (headers[i].Label?.Trim())
                            {
                                case "Monoisotopic M/Z:":
                                    double.TryParse(trailer[i], out monoisotopic);
                                    break;
                                case "Charge State:":
                                    long.TryParse(trailer[i], out charge);
                                    break;
                                case "Master Scan Number:":
                                    long.TryParse(trailer[i], out masterScan);
                                    break;
                            }
                        }
                    }

                    // C5: non-zero monoisotopic m/z is the precursor; else the target.
                    double precursorMz = monoisotopic > 0.0 ? monoisotopic : precursorTarget;
                    uint parentIndex = masterScan >= firstScan
                        ? (uint)(masterScan - firstScan)
                        : (lastMs1Index >= 0 ? (uint)lastMs1Index : uint.MaxValue);

                    WriteU32(stdout, TagMs2);
                    WriteU32(stdout, (uint)(n - firstScan)); // spectrum_index
                    WriteF64(stdout, rtSeconds);
                    WriteU32(stdout, mode);
                    WriteF64(stdout, precursorMz);
                    WriteF32(stdout, (float)isoLo);
                    WriteF32(stdout, (float)isoHi);
                    WriteU32(stdout, parentIndex);
                    stdout.WriteByte(charge > 0 && charge <= 255 ? (byte)charge : (byte)0);
                    stdout.WriteByte(msLevel);
                    WriteU16(stdout, 0); // reserved
                    WriteF32(stdout, (float)collisionEnergy);
                    WriteF32(stdout, (float)double.NaN); // precursor intensity: not in trailer extras
                    WriteString(stdout, NativeId(n));
                    WritePoints(stdout, mz, inten);
                    writtenMs2plus++;
                }
            }

            // End record: SCAN and MS2 records counted together (1.10).
            WriteU32(stdout, TagEnd);
            WriteU64(stdout, (ulong)(writtenMs1 + writtenMs2plus));
            stdout.Flush();

            if (skippedMs1 > 0)
            {
                Console.Error.WriteLine("raw2scans: warning: skipped " + skippedMs1 +
                                        " MS1 scan(s) whose retention time was not later than the previous scan");
            }

            if (ms2RtBackwards > 0)
            {
                Console.Error.WriteLine("raw2scans: note: wrote " + ms2RtBackwards +
                                        " MS2/MS3 scan(s) whose retention time was not later than the previous written scan");
            }

            Console.Error.WriteLine("raw2scans: wrote " + writtenMs1 + " MS1 scans, " +
                                    writtenMs2plus + " MS2+ records");
            return 0;
        }

        private static string NativeId(int scanNumber)
        {
            return "controllerType=0 controllerNumber=1 scan=" + scanNumber;
        }

        // Drop an exactly-zero intensity only when both neighbours are also
        // zero: keeps one zero on each side of a peak, drops runs of zeros.
        private static int DropRunOfZeros(ref double[] mz, ref double[] inten)
        {
            int keepCount = 0;
            if (mz.Length == 0)
            {
                return 0;
            }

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

            return keepCount;
        }

        private static void WritePoints(Stream s, double[] mz, double[] inten)
        {
            WriteU32(s, (uint)mz.Length);
            s.Write(MemoryMarshal.AsBytes(mz.AsSpan())); // n x f64
            var inten32 = new float[inten.Length];
            for (int i = 0; i < inten.Length; i++)
            {
                inten32[i] = (float)inten[i];
            }

            s.Write(MemoryMarshal.AsBytes(inten32.AsSpan())); // n x f32
        }

        private static void WriteString(Stream s, string value)
        {
            var bytes = System.Text.Encoding.UTF8.GetBytes(value ?? string.Empty);
            WriteU32(s, (uint)bytes.Length);
            s.Write(bytes);
        }

        // The first MS1 scan's mass range, when the filter carries one (1.10).
        private static void AddScanRange(Dictionary<string, object> meta, IRawDataPlus rawFile, int firstScan, int lastScan)
        {
            for (int n = firstScan; n <= lastScan; n++)
            {
                var filter = rawFile.GetFilterForScanNumber(n);
                if (filter == null || filter.MSOrder != MSOrderType.Ms)
                {
                    continue;
                }

                // the filter object in this RawFileReader version carries its
                // ranges only inside the filter string; the scan event's first
                // mass range is the scanned range (1.10 "when present")
                if (filter.MassRangeCount > 0)
                {
                    var r = filter.GetMassRange(0);
                    if (r.Low > 0.0 && r.High > r.Low)
                    {
                        meta["scan_range"] = new double[] { r.Low, r.High };
                    }
                }
                else
                {
                    var scanEvent = rawFile.GetScanEventForScanNumber(n);
                    if (scanEvent != null && scanEvent.MassRangeCount > 0)
                    {
                        var r = scanEvent.GetMassRange(0);
                        if (r.Low > 0.0 && r.High > r.Low)
                        {
                            meta["scan_range"] = new double[] { r.Low, r.High };
                        }
                    }
                }

                return;
            }
        }

        // The META JSON (PLAN_SERVER.md 1.4 step 3, extended by 1.10). Keys whose
        // value is empty or whose accessor throws are left out.
        private static Dictionary<string, object> BuildMeta(
            IRawDataPlus rawFile, string path, int firstScan, int lastScan, int ms1Scans, int ms2Scans)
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
            AddNum(meta, "ms2_scans", ms2Scans);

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

        private static void WriteU16(Stream s, ushort v)
        {
            Span<byte> b = stackalloc byte[2];
            BitConverter.TryWriteBytes(b, v);
            s.Write(b);
        }

        private static void WriteF32(Stream s, float v)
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
