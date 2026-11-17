<?php
// Server configuration (PLAN_SERVER.md K5). Fill in $TOKEN to enable
// upload/convert/delete; leave it empty to disable them.
$DATA_DIR  = __DIR__ . '/data';      // finished .lcms files
$INBOX_DIR = __DIR__ . '/inbox';     // uploaded source files
$JOBS_DIR  = __DIR__ . '/jobs';      // job state and logs
$LCMS_BIN  = __DIR__ . '/bin/lcms';
$RAW2SCANS = __DIR__ . '/bin/raw2scans/raw2scans';
$TOKEN     = '';                     // empty = upload/convert/delete disabled
$MAX_UPLOAD_BYTES = 20 * 1024 * 1024 * 1024;
$THREADS   = 0;                      // 0 = all cores
