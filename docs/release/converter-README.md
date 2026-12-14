# lcms converter {{VERSION}} ({{PLATFORM}})

`lcms` converts LC-MS data into `.lcms` files for the lcmsWorld web viewer: a 3D landscape
of a whole run that streams over the network, so even multi-gigabyte runs open quickly
in a browser.

Built from commit `{{COMMIT}}` of {{REPO}} (source: {{REPO}}/tree/lcms-v{{VERSION}}).

## Converting a run

```
{{EXE}} build <input> -o <output.lcms>
```

The input can be:

- an **mzML** file (profile or centroid; MS2 spectra are stored too, `--ms2` sets how);
- a **Bruker timsTOF `.d` folder** (the folder holding `analysis.tdf` and
  `analysis.tdf_bin`): every MS1 frame becomes one spectrum summed over ion mobility, and
  each frame's mobility scans are stored too, for the viewer's ion-mobility view
  (`--mobility off` leaves them out and makes a much smaller file). MS2 (PASEF and
  dia-PASEF) frames are not converted; the tool reports how many it skipped.

Then check the file and print its summary:

```
{{EXE}} verify <output.lcms>
{{EXE}} info <output.lcms>
```

Every command lists its options: `{{EXE}} --help`, `{{EXE}} build --help`.

## What to expect (timsTOF)

On a 2-hour timsTOF Pro 2 dia-PASEF run (PRIDE PXD029836, a 6.4 GB `analysis.tdf_bin`,
3,993 MS1 frames) the conversion took about 2.5 minutes on Windows and 2 minutes on Linux,
and wrote a 4.0 GB `.lcms` file, of which 1.9 GB are the mobility scans. On Linux it used
about 0.4 GB of memory, plus the operating system's cache of the raw file.

m/z and 1/K0 use the `timsrust` library's default calibration of the run. Compared with
3,000 precursors DIA-NN identified in that run, m/z read 8 ppm high (median; 10th-90th
percentile +5 to +11 ppm) and 1/K0 read 0.026 low (median).

## Viewing

Open the `.lcms` file in the lcmsWorld web viewer (File > Open, or drop it on the page),
or put it on a web server that supports range requests and open
`<viewer address>/?url=<address of the file>`.

## Licence

`lcms` is free software under the GNU Affero General Public License v3.0 (`LICENSE`).
It includes third-party libraries under their own (permissive) licences, listed with
their licence texts in `THIRD-PARTY-LICENSES.txt`.

The Windows build is not code-signed: Windows may warn when it is first run.
