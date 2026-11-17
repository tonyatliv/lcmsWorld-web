raw2scans converts a Thermo .raw file to the lcms scan stream on standard output.
It needs the Thermo RawFileReader clone at `RawFileReader/` (next to the repo root),
whose NuGet packages live in `RawFileReader/Libs/NetCore/Net8`.
That clone's licence, `RawFileReader/RawFileReader-DistributionLicense.doc`, applies to this published program.
Publish (from `tools/raw2scans/`): `dotnet publish -c Release -r linux-x64 --self-contained true -o ../../server-bundle/bin/raw2scans`.
