/* Email List Cleaner — 100% client-side.
 *
 * Pipeline: parse CSV -> find email column -> per-row syntax check ->
 * (optional) domain MX check via DNS-over-HTTPS -> filter duplicates,
 * disposable and role addresses -> build cleaned + full-report CSVs.
 *
 * Nothing is uploaded: the CSV is read locally, and only bare domain names
 * are sent to a public DNS-over-HTTPS resolver to look up MX records.
 */

// ---- reference data -------------------------------------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Common throwaway/temporary inbox providers.
const DISPOSABLE = new Set([
  "mailinator.com","guerrillamail.com","10minutemail.com","tempmail.com",
  "temp-mail.org","throwawaymail.com","yopmail.com","getnada.com","trashmail.com",
  "sharklasers.com","guerrillamailblock.com","dispostable.com","maildrop.cc",
  "mintemail.com","fakeinbox.com","tempinbox.com","mohmal.com","emailondeck.com",
  "spamgourmet.com","mailnesia.com","tempmailo.com","moakt.com","luxusmail.org",
]);

// Local-parts that usually belong to a team, not a person.
const ROLE_PREFIXES = new Set([
  "info","admin","support","sales","contact","help","office","team","hello",
  "billing","noreply","no-reply","donotreply","postmaster","webmaster","abuse",
  "marketing","hr","jobs","careers","enquiries","inquiries","service","services",
]);

// ---- DNS-over-HTTPS domain check -----------------------------------------

const domainCache = new Map(); // domain -> boolean (has mail records)

async function domainHasMail(domain) {
  if (domainCache.has(domain)) return domainCache.get(domain);

  const ask = async (type) => {
    const url = `https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=${type}`;
    const res = await fetch(url, { headers: { accept: "application/dns-json" } });
    if (!res.ok) throw new Error("dns http " + res.status);
    return res.json();
  };

  let ok = false;
  try {
    const mx = await ask("MX");
    if (mx.Status === 0 && Array.isArray(mx.Answer) &&
        mx.Answer.some(a => a.type === 15)) {
      ok = true;
    } else {
      // No MX -> a domain with an A record can still act as its own mail host.
      const a = await ask("A");
      ok = a.Status === 0 && Array.isArray(a.Answer) &&
           a.Answer.some(r => r.type === 1);
    }
  } catch (e) {
    ok = null; // couldn't determine (network/DNS hiccup)
  }
  domainCache.set(domain, ok);
  return ok;
}

// Resolve many domains with limited concurrency and progress reporting.
async function resolveDomains(domains, onProgress) {
  const CONCURRENCY = 12;
  let i = 0, done = 0;
  const total = domains.length;

  async function worker() {
    while (i < total) {
      const d = domains[i++];
      await domainHasMail(d);
      done++;
      if (done % 5 === 0 || done === total) onProgress(done, total);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, worker));
}

// ---- CSV helpers ----------------------------------------------------------

function detectEmailColumn(fields, rows) {
  // Prefer a header literally named like an email column.
  const named = fields.findIndex(f =>
    ["email", "e-mail", "email address", "emails"].includes(String(f).trim().toLowerCase()));
  if (named !== -1) return fields[named];

  // Otherwise pick the column with the most email-shaped cells.
  let best = fields[0], bestHits = -1;
  for (const f of fields) {
    let hits = 0;
    for (const r of rows.slice(0, 200)) {
      if (EMAIL_RE.test(String(r[f] || "").trim())) hits++;
    }
    if (hits > bestHits) { best = f; bestHits = hits; }
  }
  return best;
}

function classify(email, opts, seen) {
  const value = String(email || "").trim();
  if (!value)               return { keep: false, status: "empty",      reason: "blank cell" };
  if (!EMAIL_RE.test(value))return { keep: false, status: "invalid",    reason: "bad syntax" };

  const lower = value.toLowerCase();
  const [local, domain] = lower.split("@");

  if (opts.dupes && seen.has(lower))
    return { keep: false, status: "duplicate", reason: "already seen", domain };
  if (opts.disposable && DISPOSABLE.has(domain))
    return { keep: false, status: "disposable", reason: "throwaway domain", domain };
  if (opts.role && ROLE_PREFIXES.has(local))
    return { keep: false, status: "role", reason: "role-based address", domain };

  return { keep: true, status: "ok", reason: "", domain };
}

// ---- UI wiring ------------------------------------------------------------

const el = id => document.getElementById(id);
const fileInput = el("file"), drop = el("drop"), filename = el("filename");
const colRow = el("colRow"), colSelect = el("colSelect");
const runBtn = el("run"), progress = el("progress"), bar = el("bar");
const statusText = el("statusText"), stats = el("stats");
const downloadBtn = el("download"), downloadFullBtn = el("downloadFull");

let parsed = null;           // { rows, fields }
let cleanedCsv = null, fullCsv = null;

function setStatus(msg) { statusText.textContent = msg; }
function setBar(pct) { progress.style.display = "block"; bar.style.width = pct + "%"; }

// Drag & drop.
["dragenter", "dragover"].forEach(ev =>
  drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add("drag"); }));
["dragleave", "drop"].forEach(ev =>
  drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove("drag"); }));
drop.addEventListener("drop", e => {
  if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener("change", e => {
  if (e.target.files.length) handleFile(e.target.files[0]);
});

function handleFile(file) {
  filename.textContent = "Reading " + file.name + " …";
  runBtn.disabled = true;
  stats.style.display = "none";
  downloadBtn.style.display = downloadFullBtn.style.display = "none";

  Papa.parse(file, {
    header: true, skipEmptyLines: true, worker: true,
    complete: (res) => {
      const fields = res.meta.fields || [];
      const rows = res.data || [];
      if (!fields.length || !rows.length) {
        filename.textContent = "";
        setStatus("Couldn't read any rows from that file. Is it a CSV with a header?");
        return;
      }
      parsed = { rows, fields };
      const guessed = detectEmailColumn(fields, rows);
      colSelect.innerHTML = fields
        .map(f => `<option ${f === guessed ? "selected" : ""}>${f}</option>`).join("");
      colRow.style.display = "flex";
      filename.textContent = `${file.name} — ${rows.length.toLocaleString()} rows`;
      runBtn.disabled = false;
      setStatus("");
    },
    error: (err) => { filename.textContent = ""; setStatus("Parse error: " + err.message); },
  });
}

runBtn.addEventListener("click", run);

async function run() {
  if (!parsed) return;
  runBtn.disabled = true;
  downloadBtn.style.display = downloadFullBtn.style.display = "none";

  const opts = {
    mx: el("optMx").checked,
    dupes: el("optDupes").checked,
    disposable: el("optDisposable").checked,
    role: el("optRole").checked,
  };
  const col = colSelect.value;
  const { rows } = parsed;

  // Pass 1: syntax / duplicate / disposable / role.
  setBar(2); setStatus("Checking addresses …");
  const seen = new Set();
  const results = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const r = classify(rows[i][col], opts, seen);
    if (r.status === "ok" || r.keep) seen.add(String(rows[i][col]).trim().toLowerCase());
    results[i] = r;
  }

  // Pass 2: optional domain MX check (only for still-surviving rows).
  if (opts.mx) {
    const domains = [...new Set(
      results.filter(r => r.keep && r.domain).map(r => r.domain)
    )];
    setStatus(`Checking ${domains.length.toLocaleString()} unique domains …`);
    await resolveDomains(domains, (done, total) => {
      setBar(5 + (done / total) * 90);
      setStatus(`Checking domains … ${done.toLocaleString()}/${total.toLocaleString()}`);
    });
    for (const r of results) {
      if (!r.keep) continue;
      const ok = domainCache.get(r.domain);
      if (ok === false) { r.keep = false; r.status = "dead-domain"; r.reason = "no MX/A records"; }
      else if (ok === null) { r.status = "unknown-domain"; r.reason = "domain check inconclusive"; }
    }
  }

  setBar(100);

  // Tally.
  let clean = 0, removed = 0, dupes = 0;
  for (const r of results) {
    if (r.keep) clean++; else removed++;
    if (r.status === "duplicate") dupes++;
  }
  el("sTotal").textContent = rows.length.toLocaleString();
  el("sClean").textContent = clean.toLocaleString();
  el("sBad").textContent = removed.toLocaleString();
  el("sDupes").textContent = dupes.toLocaleString();
  stats.style.display = "grid";
  setStatus(`Done — ${clean.toLocaleString()} clean addresses kept, ${removed.toLocaleString()} removed.`);

  // Build CSVs.
  const origFields = parsed.fields;
  const cleanRows = [];
  const fullRows = [];
  for (let i = 0; i < rows.length; i++) {
    const base = origFields.reduce((o, f) => (o[f] = rows[i][f], o), {});
    if (results[i].keep) cleanRows.push(base);
    fullRows.push({ ...base, _status: results[i].status, _reason: results[i].reason });
  }
  cleanedCsv = Papa.unparse(cleanRows.length ? cleanRows : [{}], { columns: origFields });
  fullCsv = Papa.unparse(fullRows, { columns: [...origFields, "_status", "_reason"] });

  downloadBtn.style.display = "block";
  downloadFullBtn.style.display = "block";
  runBtn.disabled = false;
}

function download(csv, name) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
downloadBtn.addEventListener("click", () => download(cleanedCsv, "cleaned_emails.csv"));
downloadFullBtn.addEventListener("click", () => download(fullCsv, "email_report.csv"));
