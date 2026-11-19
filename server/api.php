<?php
// lcms server stub (PLAN_SERVER.md K5). PHP >= 7.4, standard extensions only.
// Every answer is JSON except `read`, which streams bytes.

require __DIR__ . '/config.php';

// ---------------------------------------------------------------- responses

function json_out($data, $status = 200)
{
    http_response_code($status);
    header('Content-Type: application/json');
    echo json_encode($data);
    exit;
}

function fail($status, $message)
{
    json_out(array('error' => $message), $status);
}

// ------------------------------------------------------------- name rule 1.6

function name_ok($name)
{
    if (!is_string($name) || $name === '') {
        return false;
    }
    if (strpos($name, '..') !== false) {
        return false;
    }
    return preg_match('/^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/', $name) === 1;
}

// upload/convert/delete need X-Lcms-Token == $TOKEN; empty $TOKEN = disabled.
function require_token()
{
    global $TOKEN;
    if ($TOKEN === '') {
        fail(403, 'this action is disabled on this server (no token configured)');
    }
    $given = isset($_SERVER['HTTP_X_LCMS_TOKEN']) ? $_SERVER['HTTP_X_LCMS_TOKEN'] : '';
    if (!hash_equals($TOKEN, $given)) {
        fail(403, 'missing or wrong X-Lcms-Token');
    }
}

// ------------------------------------------------------------------- jobs

// job object = the ID.json fields + progress + state (+ log when failed).
function job_object($jobsDir, $id)
{
    $json = $jobsDir . '/' . $id . '.json';
    if (!is_file($json)) {
        return null;
    }
    $job = json_decode(file_get_contents($json), true);
    if (!is_array($job)) {
        return null;
    }

    $progress = null;
    $pf = $jobsDir . '/' . $id . '.progress';
    if (is_file($pf)) {
        $decoded = json_decode(file_get_contents($pf), true);
        if (is_array($decoded)) {
            $progress = $decoded;
        }
    }
    $job['progress'] = $progress;

    $exitFile = $jobsDir . '/' . $id . '.exit';
    if (is_file($exitFile)) {
        $code = trim(file_get_contents($exitFile));
        $out = isset($job['output']) ? $job['output'] : '';
        if ($code === '') {
            // `echo $? > ...` creates the file before writing it: a reader can
            // briefly see an empty file while the job is finishing.
            $job['state'] = 'running';
        } elseif ($code === '0' && $out !== '' && is_file($out)) {
            $job['state'] = 'done';
        } else {
            $job['state'] = 'failed';
            $log = $jobsDir . '/' . $id . '.log';
            if (is_file($log)) {
                $bytes = (int) filesize($log);
                $fh = fopen($log, 'rb');
                if ($bytes > 2000) {
                    fseek($fh, $bytes - 2000);
                }
                $job['log'] = stream_get_contents($fh);
                fclose($fh);
            }
        }
    } else {
        $job['state'] = 'running';
    }
    return $job;
}

function all_jobs($jobsDir)
{
    $jobs = array();
    foreach (glob($jobsDir . '/*.json') ?: array() as $f) {
        $id = basename($f, '.json');
        $job = job_object($jobsDir, $id);
        if ($job !== null) {
            $jobs[] = $job;
        }
    }
    return $jobs;
}

// ------------------------------------------------------------------- read

function serve_file($path)
{
    global $DATA_DIR;

    $size = (int) filesize($path);
    $mtime = (int) filemtime($path);

    header('Content-Type: application/octet-stream');
    header('Cache-Control: public, max-age=3600');
    header('ETag: "' . $size . '-' . $mtime . '"');
    header('Accept-Ranges: bytes');

    $start = 0;
    $end = $size - 1;
    $status = 200;

    $range = isset($_SERVER['HTTP_RANGE']) ? trim($_SERVER['HTTP_RANGE']) : '';
    if ($range !== '') {
        // Only a single "bytes=A-B" range; anything else is unsatisfiable.
        if (!preg_match('/^bytes=(\d*)-(\d*)$/', $range, $m)
            || ($m[1] === '' && $m[2] === '')) {
            header('Content-Range: bytes */' . $size);
            fail(416, 'bad range');
        }
        if ($m[1] === '') {
            // suffix: last N bytes
            $n = (int) $m[2];
            if ($n <= 0) {
                header('Content-Range: bytes */' . $size);
                fail(416, 'bad range');
            }
            $start = max(0, $size - $n);
            $end = $size - 1;
        } else {
            $start = (int) $m[1];
            $end = $m[2] === '' ? $size - 1 : (int) $m[2];
        }
        if ($start > $end || $start >= $size || ($m[2] !== '' && $end >= $size && $end > $size - 1)) {
            header('Content-Range: bytes */' . $size);
            fail(416, 'range not satisfiable');
        }
        if ($end > $size - 1) {
            $end = $size - 1;
        }
        $status = 206;
        http_response_code(206);
        header('Content-Range: bytes ' . $start . '-' . $end . '/' . $size);
    } else {
        http_response_code(200);
    }

    header('Content-Length: ' . ($end - $start + 1));

    if ($_SERVER['REQUEST_METHOD'] === 'HEAD') {
        exit;
    }

    ini_set('zlib.output_compression', '0');
    while (ob_get_level()) {
        ob_end_clean();
    }

    $fh = fopen($path, 'rb');
    fseek($fh, $start);
    $remaining = $end - $start + 1;
    while ($remaining > 0) {
        $chunk = fread($fh, (int) min(65536, $remaining));
        if ($chunk === false || $chunk === '') {
            break;
        }
        echo $chunk;
        flush();
        $remaining -= strlen($chunk);
    }
    fclose($fh);
    exit;
}

// ---------------------------------------------------------------- actions

// CORS for the viewer (same headers on every answer).
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Headers: Range');
header('Access-Control-Expose-Headers: Content-Range, Accept-Ranges');
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(204);
    exit;
}

$action = isset($_GET['action']) ? $_GET['action'] : '';

switch ($action) {
    case 'list': {
        $files = array();
        foreach (glob($DATA_DIR . '/*.lcms') ?: array() as $f) {
            $files[] = array(
                'name' => basename($f),
                'size' => (int) filesize($f),
                'mtime' => (int) filemtime($f),
            );
        }
        json_out(array('files' => $files, 'jobs' => all_jobs($JOBS_DIR)));
        // not reached
        break;
    }

    case 'read': {
        $name = isset($_GET['file']) ? $_GET['file'] : '';
        if (!name_ok($name)) {
            fail(400, 'bad file name');
        }
        $path = $DATA_DIR . '/' . $name;
        if (!is_file($path)) {
            fail(404, 'no such file');
        }
        serve_file($path);
        break;
    }

    case 'upload': {
        require_token();
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            fail(405, 'POST required');
        }
        $name = isset($_GET['name']) ? $_GET['name'] : '';
        if (!name_ok($name)) {
            fail(400, 'bad file name');
        }
        $offset = isset($_GET['offset']) ? (int) $_GET['offset'] : -1;
        if ($offset < 0) {
            fail(400, 'bad offset');
        }
        $tmp = $INBOX_DIR . '/' . $name . '.upload';
        $have = is_file($tmp) ? (int) filesize($tmp) : 0;
        if ($have !== $offset) {
            json_out(array('size' => $have), 409);
        }
        $declared = isset($_SERVER['CONTENT_LENGTH']) ? (int) $_SERVER['CONTENT_LENGTH'] : 0;
        if ($have + $declared > $MAX_UPLOAD_BYTES) {
            fail(413, 'upload would exceed the size limit');
        }
        $in = fopen('php://input', 'rb');
        $out = fopen($tmp, 'ab');
        $copied = 0;
        while (!feof($in)) {
            $chunk = fread($in, 65536);
            if ($chunk === false || $chunk === '') {
                break;
            }
            if ($have + $copied + strlen($chunk) > $MAX_UPLOAD_BYTES) {
                fclose($in);
                fclose($out);
                fail(413, 'upload would exceed the size limit');
            }
            fwrite($out, $chunk);
            $copied += strlen($chunk);
        }
        fclose($in);
        fclose($out);
        json_out(array('size' => $have + $copied));
        break;
    }

    case 'upload_done': {
        require_token();
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            fail(405, 'POST required');
        }
        $name = isset($_GET['name']) ? $_GET['name'] : '';
        if (!name_ok($name)) {
            fail(400, 'bad file name');
        }
        $tmp = $INBOX_DIR . '/' . $name . '.upload';
        if (!is_file($tmp)) {
            fail(404, 'no upload in progress');
        }
        rename($tmp, $INBOX_DIR . '/' . $name);
        json_out(array('name' => $name, 'size' => (int) filesize($INBOX_DIR . '/' . $name)));
        break;
    }

    case 'convert': {
        require_token();
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            fail(405, 'POST required');
        }
        if (!function_exists('exec')) {
            fail(501, 'this server has exec disabled (see PHP disable_functions)');
        }
        $name = isset($_GET['name']) ? $_GET['name'] : '';
        if (!name_ok($name)) {
            fail(400, 'bad file name');
        }
        $lower = strtolower($name);
        if (substr($lower, -5) !== '.mzml' && substr($lower, -4) !== '.raw') {
            fail(400, 'the input must end in .mzML, .mzml or .raw');
        }
        $input = $INBOX_DIR . '/' . $name;
        if (!is_file($input)) {
            fail(404, 'no such inbox file');
        }
        if (!is_file($LCMS_BIN)) {
            fail(500, 'the lcms binary is missing on this server');
        }
        $isRaw = substr($lower, -4) === '.raw';
        if ($isRaw && !is_file($RAW2SCANS)) {
            fail(500, 'the raw2scans binary is missing on this server');
        }

        $output = $DATA_DIR . '/' . preg_replace('/\.(mzML|mzml|raw)$/i', '', $name) . '.lcms';
        foreach (all_jobs($JOBS_DIR) as $job) {
            if (($job['state'] ?? '') === 'running' && ($job['output'] ?? '') === $output) {
                fail(409, 'a job for this output is already running');
            }
        }

        // bash is needed for `set -o pipefail`
        $bashRc = 0;
        $bashOut = array();
        exec('command -v bash 2>/dev/null', $bashOut, $bashRc);
        if ($bashRc !== 0 || empty($bashOut[0])) {
            fail(500, 'bash is required');
        }

        $id = bin2hex(random_bytes(8));
        $threads = $THREADS > 0 ? ' --threads ' . (int) $THREADS : '';
        $lossless = isset($_GET['lossless']) && $_GET['lossless'] !== '' && $_GET['lossless'] !== '0'
            ? ' --lossless'
            : '';
        $outQ = escapeshellarg($output);
        $log = $JOBS_DIR . '/' . $id . '.log';
        $exitFile = $JOBS_DIR . '/' . $id . '.exit';
        $progressFile = $JOBS_DIR . '/' . $id . '.progress';

        if ($isRaw) {
            $cmd = escapeshellarg($RAW2SCANS) . ' ' . escapeshellarg($input)
                . ' | ' . escapeshellarg($LCMS_BIN) . ' build - -o ' . $outQ
                . ' --source-name ' . escapeshellarg($name)
                . ' --progress-file ' . escapeshellarg($progressFile)
                . $threads
                . $lossless;
        } else {
            $cmd = escapeshellarg($LCMS_BIN) . ' build ' . escapeshellarg($input)
                . ' -o ' . $outQ
                . ' --source-name ' . escapeshellarg($name)
                . ' --progress-file ' . escapeshellarg($progressFile)
                . $threads
                . $lossless;
        }
        $inner = 'set -o pipefail; ' . $cmd . '; echo $? > ' . escapeshellarg($exitFile);

        $job = array(
            'id' => $id,
            'input' => $input,
            'output' => $output,
            'started' => time(),
        );
        file_put_contents($JOBS_DIR . '/' . $id . '.json', json_encode($job));

        // Detach so the request returns at once.
        exec('nohup bash -c ' . escapeshellarg($inner) . ' > '
            . escapeshellarg($log) . ' 2>&1 &');

        $job['progress'] = null;
        $job['state'] = 'running';
        json_out($job);
        break;
    }

    case 'status': {
        $id = isset($_GET['job']) ? $_GET['job'] : '';
        if (!preg_match('/^[0-9a-f]{16}$/', $id)) {
            fail(400, 'bad job id');
        }
        $job = job_object($JOBS_DIR, $id);
        if ($job === null) {
            fail(404, 'no such job');
        }
        json_out($job);
        break;
    }

    case 'delete': {
        require_token();
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
            fail(405, 'POST required');
        }
        $name = isset($_GET['file']) ? $_GET['file'] : '';
        if (!name_ok($name) || strtolower(substr($name, -5)) !== '.lcms') {
            fail(400, 'bad file name');
        }
        $path = $DATA_DIR . '/' . $name;
        if (!is_file($path)) {
            fail(404, 'no such file');
        }
        unlink($path);
        // also remove annotation files with the same root name (N6)
        $root = substr($name, 0, -5);
        foreach (array('.mzid', '.mzid.gz', '.mzTab', '.mztab', '.csv', '.tsv', '.csv.gz', '.tsv.gz') as $ext) {
            $ann = $DATA_DIR . '/' . $root . $ext;
            if (is_file($ann)) {
                unlink($ann);
            }
        }
        json_out(array('deleted' => $name));
        break;
    }

    default:
        fail(400, 'unknown action');
}
