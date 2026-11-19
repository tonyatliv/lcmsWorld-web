// K6.4: the convert page (plain JavaScript, no build step).
"use strict";

const PIECE = 8 * 1024 * 1024;

const tokenEl = document.getElementById("token");
const fileEl = document.getElementById("file");
const losslessEl = document.getElementById("lossless");
const goEl = document.getElementById("go");
const progressEl = document.getElementById("progress");
const jobsEl = document.getElementById("jobs");
const logEl = document.getElementById("log");

tokenEl.value = sessionStorage.getItem("lcms-token") || "";
tokenEl.addEventListener("input", () => sessionStorage.setItem("lcms-token", tokenEl.value));

function headers() {
  return { "X-Lcms-Token": tokenEl.value };
}

function say(message) {
  progressEl.textContent = message;
}

function log(message, cls) {
  const p = document.createElement("div");
  p.className = cls || "";
  p.textContent = message;
  logEl.appendChild(p);
}

async function api(action, method) {
  const resp = await fetch("api.php?action=" + action, { method: method || "GET", headers: headers() });
  let body = null;
  try {
    body = await resp.json();
  } catch (e) {
    /* non-JSON answer */
  }
  return { ok: resp.ok, status: resp.status, body };
}

async function upload(file) {
  const name = file.name;
  let offset = 0;
  for (;;) {
    const end = Math.min(offset + PIECE, file.size);
    const url = "api.php?action=upload&name=" + encodeURIComponent(name) + "&offset=" + offset;
    let resp;
    try {
      resp = await fetch(url, { method: "POST", headers: headers(), body: file.slice(offset, end) });
    } catch (e) {
      throw new Error("upload failed: " + e);
    }
    let body = null;
    try {
      body = await resp.json();
    } catch (e) {
      /* ignore */
    }
    if (resp.status === 409) {
      // resume from the size the server reports (also resumes old interrupted uploads)
      if (body && typeof body.size === "number") {
        if (body.size === offset) throw new Error("the server cannot accept more at offset " + offset);
        offset = body.size;
        continue;
      }
      throw new Error("upload refused at offset " + offset);
    }
    if (!resp.ok) throw new Error("upload failed: HTTP " + resp.status + (body && body.error ? ": " + body.error : ""));
    offset = body && typeof body.size === "number" ? body.size : end;
    say("uploaded " + (offset / 1048576).toFixed(1) + " / " + (file.size / 1048576).toFixed(1) + " MB");
    if (offset >= file.size) break;
  }
  const done = await api("upload_done&name=" + encodeURIComponent(name), "POST");
  if (!done.ok) throw new Error("upload_done failed: HTTP " + done.status);
  return name;
}

let pollTimer = null;

function jobProgressText(job) {
  const p = job.progress;
  if (!p) return job.state === "running" ? "starting…" : "";
  const of = p.expected_scans ? " / " + p.expected_scans + " scans" : " scans";
  const el = p.elapsed_s ? ", " + Math.round(p.elapsed_s) + " s" : "";
  return p.scans + of + el;
}

function renderJobs(jobs) {
  jobs.sort((a, b) => (b.started || 0) - (a.started || 0));
  jobsEl.innerHTML = "<tr><th>input</th><th>state</th><th>progress</th><th></th></tr>";
  for (const job of jobs) {
    const tr = document.createElement("tr");
    const outName = (job.output || "").split(/[\\/]/).pop();
    const cells = [job.input.split(/[\\/]/).pop(), job.state, jobProgressText(job)];
    cells.forEach((text, i) => {
      const td = document.createElement("td");
      if (i === 1) td.className = job.state;
      td.textContent = text || "";
      tr.appendChild(td);
    });
    const td = document.createElement("td");
    if (job.state === "done" && outName) {
      const a = document.createElement("a");
      a.href = "./?file=" + encodeURIComponent(outName);
      a.textContent = "open";
      td.appendChild(a);
      td.appendChild(document.createTextNode(" "));
      const copy = document.createElement("button");
      copy.type = "button";
      copy.textContent = "copy link";
      copy.addEventListener("click", () => {
        const link = new URL("./?file=" + encodeURIComponent(outName), window.location.href).href;
        void navigator.clipboard.writeText(link);
      });
      td.appendChild(copy);
    } else if (job.state === "failed" && job.log) {
      const pre = document.createElement("div");
      pre.textContent = String(job.log).slice(-500);
      pre.style.fontSize = "0.8rem";
      td.appendChild(pre);
    }
    tr.appendChild(td);
    jobsEl.appendChild(tr);
  }
}

async function refreshJobs() {
  const list = await api("list");
  if (list.ok && list.body) renderJobs(list.body.jobs || []);
}

async function watchJob(id) {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    const st = await api("status&job=" + encodeURIComponent(id));
    if (!st.ok) return;
    const job = st.body;
    if (job.state === "running") {
      say("converting: " + jobProgressText(job));
    } else if (job.state === "done") {
      clearInterval(pollTimer);
      pollTimer = null;
      say("done.");
      const outName = (job.output || "").split(/[\\/]/).pop();
      log(job.input + " -> " + outName + " is ready.", "done");
    } else {
      clearInterval(pollTimer);
      pollTimer = null;
      say("failed.");
      log("conversion failed: " + (job.log ? String(job.log).slice(-2000) : "no log"), "failed");
    }
    await refreshJobs();
  }, 2000);
}

goEl.addEventListener("click", async () => {
  const file = fileEl.files && fileEl.files[0];
  if (!file) {
    say("choose a file first.");
    return;
  }
  if (!/\.(mzML|mzml|raw)$/i.test(file.name)) {
    say("the file must end in .mzML, .mzml or .raw.");
    return;
  }
  goEl.disabled = true;
  try {
    const name = await upload(file);
    say("upload finished, starting the conversion…");
    let action = "convert&name=" + encodeURIComponent(name);
    if (losslessEl.checked) action += "&lossless=1";
    const cv = await api(action, "POST");
    if (!cv.ok || !cv.body || !cv.body.id) {
      throw new Error("convert failed: HTTP " + cv.status + (cv.body && cv.body.error ? ": " + cv.body.error : ""));
    }
    log("job " + cv.body.id + " started for " + name, "running");
    watchJob(cv.body.id);
  } catch (e) {
    say("error.");
    log(String(e && e.message ? e.message : e), "failed");
  } finally {
    goEl.disabled = false;
  }
});

refreshJobs();
