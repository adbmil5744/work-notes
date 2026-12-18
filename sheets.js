'use strict';
// Google Sheets sync for Work Notes.
// Pure row/merge/template helpers are unit-tested in sheets.test.js; the
// browser wrapper (WorkNotesSync) talks to the Google Identity Services token
// client and the Sheets API v4. Nothing loads or calls Google until the user
// pastes a client ID and signs in. The drive.file scope means the app can
// only see the one spreadsheet it created, never the rest of the Drive.
const SHEETS_HEADERS = ['ID','Date','Start','End','Minutes','Category','Project','Note','Kind','Recorded'];
const SHEETS_TAB = 'Entries';
const SHEET_TITLE = 'Work Notes log';
const TAB_NAMES = ['Read me','Entries','Time off','Daily','Weekly','Fiscal year'];
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const SYNC_KEY = 'work-notes.sync.v1';
const FY_START = '2026-07-01';
const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
// A1 ranges must single-quote sheet names; names with spaces ('Read me', 'Time off', 'Fiscal year') fail with HTTP 400 otherwise.
const qTab = t => "'" + String(t).replace(/'/g, "''") + "'!";

function entryToRow(e, bucketName) {
  return [e.id, e.date, e.start || '', e.end || '', e.mins,
    bucketName(e.bucket), (e.project || ''), (e.detail || ''),
    e.bucket === 'break' ? 'break' : 'work', e.recorded || ''];
}

function rowToEntry(row) {
  if (!row || typeof row[0] !== 'string' || !row[0]) return null;
  const [id, date, start, end, mins, category, project, note, kind, recorded] = row;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return null;
  const minutes = Number(mins);
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  let bucket = '';
  if (kind === 'break' || category === 'Break / non-work') bucket = 'break';
  else {
    const i = (typeof BUCKETS !== 'undefined' ? BUCKETS : []).indexOf(category);
    if (i < 0) return null;
    bucket = String(i + 1);
  }
  return { id, date: String(date), bucket, mins: Math.round(minutes),
    detail: String(note || ''), project: String(project || ''),
    start: timeRe.test(start) ? start : '', end: timeRe.test(end) ? end : '',
    recorded: String(recorded || '') };
}

// Index of each entry ID in the sheet's ID column (values from A2:A),
// keyed to the 1-based sheet row number.
function idRowMap(colValues) {
  const map = new Map();
  (colValues || []).forEach((cell, i) => { if (cell && cell[0]) map.set(String(cell[0]), i + 2); });
  return map;
}

// Split pending upserts into row updates (entry already on the sheet) and appends.
function planUpserts(rowMap, entries, bucketName) {
  const updates = [], appends = [];
  for (const e of entries) {
    const row = rowMap.get(e.id);
    const values = entryToRow(e, bucketName);
    if (row) updates.push({ row, values }); else appends.push(values);
  }
  return { updates, appends };
}

// Sheet rows to delete, highest first so earlier deletions don't shift later ones.
function planDeletes(rowMap, ids) {
  return ids.map(id => rowMap.get(id)).filter(Boolean).sort((a, b) => b - a);
}

// Merge a fresh read of the sheet into the local log.
// remoteEntries: every row currently on the sheet. syncedIds: IDs known to be
// on the sheet. pending: ops not yet pushed. A local entry that is not on the
// sheet and was never synced is new (upload it); one that was synced but is
// gone was deleted on another device (drop it locally). Pending local upserts
// win over the sheet copy until they are pushed.
function mergeAll(local, remoteEntries, syncedIds, pending) {
  const remoteById = new Map(remoteEntries.map(e => [e.id, e]));
  const pendingUpserts = new Map(pending.filter(o => o.op === 'upsert').map(o => [o.entry.id, o.entry]));
  const pendingDeletes = new Set(pending.filter(o => o.op === 'delete').map(o => o.id));
  const synced = new Set(syncedIds);
  const merged = [], upload = [], removed = [];
  const seen = new Set();
  for (const e of local) {
    if (pendingDeletes.has(e.id)) continue;
    if (pendingUpserts.has(e.id)) { merged.push(pendingUpserts.get(e.id)); seen.add(e.id); continue; }
    const r = remoteById.get(e.id);
    if (r) { merged.push(r); seen.add(e.id); }
    else if (!synced.has(e.id)) { merged.push(e); seen.add(e.id); upload.push(e); }
    else removed.push(e.id);
  }
  for (const r of remoteEntries) {
    if (!seen.has(r.id) && !pendingDeletes.has(r.id)) { merged.push(r); seen.add(r.id); }
  }
  merged.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  return { merged, upload, removed };
}

// ---- Workbook structure ----
// buildTemplate() must match verify/build_template.py cell for cell;
// sheets.test.js compares the two against verify/template-formulas.json.
function buildTemplate() {
  const FY = "'Fiscal year'!";
  const buckets = (typeof BUCKETS !== 'undefined') ? BUCKETS : [];
  const tpl = {};
  const put = (tab, coord, val) => { (tpl[tab] = tpl[tab] || {})[coord] = val; };
  const colLetter = n => { let s = ''; while (n > 0) { s = String.fromCharCode(65 + (n - 1) % 26) + s; n = Math.floor((n - 1) / 26); } return s; };

  const lines = [
    'Work Notes time log',
    '',
    'This workbook is the shared record for the Work Notes app. The app writes reviewed entries to the Entries tab; every other tab reads from it automatically. You can also type rows by hand.',
    '',
    'Tabs',
    '  Entries - one row per time entry: date, minutes (required), optional start/end, category, optional second-level project (e.g. banquet campaign), and a note (e.g. meeting with caterer). Kind is "work" or "break". The app fills ID and Kind; if you add a row by hand, give it any unique ID, set Kind to "work", and pick the exact category name from the Weekly tab header row.',
    '  Daily - every day of the fiscal year with work hours, break hours, and entry counts.',
    '  Weekly - totals per category for each week.',
    '  Time off - record vacation days, personal hours, and holidays here. Pick the type in column B; for Personal hours and Holiday put the hours missed in column C.',
    '  Fiscal year - July 1 to June 30, one row per week (52 or 53 weeks, whatever the year needs).',
    '',
    'How weeks work',
    '  Weeks run Sunday to Saturday. Each row shows both the Sunday the week starts ("Week of") and the Saturday it ends ("Week ending"). The first and last rows are clipped to the fiscal year, so no day is double-counted across years.',
    '',
    'Expected hours',
    '  On the Fiscal year tab: expected hours for a full week (default 40) and the workdays in a full week (default 5, so a vacation day counts as 8 hours). A normal week\'s expected hours are the full week minus vacation days and personal/holiday hours, never below zero. The first and last weeks of the year are partial, so they prorate: the daily rate (full week / workdays) times the Monday-Friday days in the clipped window. Type your own number in "Expected override" for any week that looks wrong - an override replaces the computed expected hours entirely, and time off is then not subtracted again.',
    '  Surplus/deficit and the running tallies stay blank for weeks ending in the future, so planned time never counts as already missed. Each Time off row lowers its week\'s expected hours once; a vacation day already stands in for the whole day, so do not also log personal hours on a vacation day.',
    '',
    'Rules that keep the formulas working',
    '  Do not rename the tabs or the header row (row 1) of Entries or Time off.',
    '  Dates must be real dates, not text. The app writes real dates; if you type by hand, let Sheets recognize the date.',
    '  Category names must match the app\'s 13 buckets exactly - the Weekly headers show them.',
    '  To start a new fiscal year, change "Fiscal year start" on the Fiscal year tab and clear old Entries rows (export a CSV first if you want the archive).'
  ];
  lines.forEach((t, i) => { if (t) put('Read me', 'A' + (i + 1), t); });

  SHEETS_HEADERS.forEach((h, j) => put('Entries', colLetter(j + 1) + '1', h));
  ['Date', 'Type', 'Hours', 'Note'].forEach((h, j) => put('Time off', colLetter(j + 1) + '1', h));

  ['Date', 'Day', 'Work hours', 'Break / non-work hours', 'Work entries'].forEach((h, j) => put('Daily', colLetter(j + 1) + '1', h));
  put('Daily', 'A2', `=${FY}$B$2`);
  for (let i = 3; i <= 371; i++) put('Daily', 'A' + i, `=IF(A${i - 1}="","",IF(A${i - 1}+1<=${FY}$B$3,A${i - 1}+1,""))`);
  for (let i = 2; i <= 371; i++) {
    put('Daily', 'B' + i, `=IF(A${i}="","",TEXT(A${i},"ddd"))`);
    put('Daily', 'C' + i, `=IF(A${i}="","",ROUND(SUMIFS(Entries!$E:$E,Entries!$B:$B,$A${i},Entries!$I:$I,"work")/60,2))`);
    put('Daily', 'D' + i, `=IF(A${i}="","",ROUND(SUMIFS(Entries!$E:$E,Entries!$B:$B,$A${i},Entries!$I:$I,"break")/60,2))`);
    put('Daily', 'E' + i, `=IF(A${i}="","",COUNTIFS(Entries!$B:$B,$A${i},Entries!$I:$I,"work"))`);
  }

  const weekHeads = ['Week of (Sun)', 'Week ending (Sat)', ...buckets, 'Work hours', 'Break / non-work'];
  weekHeads.forEach((h, j) => put('Weekly', colLetter(j + 1) + '1', h));
  put('Weekly', 'B2', `=${FY}$B$2+MOD(6-WEEKDAY(${FY}$B$2,2),7)`);
  for (let i = 3; i <= 56; i++) put('Weekly', 'B' + i, `=IF(B${i - 1}="","",IF(B${i - 1}+7-6<=${FY}$B$3,B${i - 1}+7,""))`);
  for (let i = 2; i <= 56; i++) {
    const lo = `MAX($B${i}-6,${FY}$B$2)`, hi = `MIN($B${i},${FY}$B$3)`;
    put('Weekly', 'A' + i, `=IF(B${i}="","",B${i}-6)`);
    for (let j = 3; j <= 15; j++) put('Weekly', colLetter(j) + i, `=IF($B${i}="","",ROUND(SUMIFS(Entries!$E:$E,Entries!$B:$B,">="&${lo},Entries!$B:$B,"<="&${hi},Entries!$F:$F,${colLetter(j)}$1,Entries!$I:$I,"work")/60,2))`);
    put('Weekly', 'P' + i, `=IF($B${i}="","",ROUND(SUMIFS(Entries!$E:$E,Entries!$B:$B,">="&${lo},Entries!$B:$B,"<="&${hi},Entries!$I:$I,"work")/60,2))`);
    put('Weekly', 'Q' + i, `=IF($B${i}="","",ROUND(SUMIFS(Entries!$E:$E,Entries!$B:$B,">="&${lo},Entries!$B:$B,"<="&${hi},Entries!$I:$I,"break")/60,2))`);
  }

  put('Fiscal year', 'A1', 'Settings');
  put('Fiscal year', 'A2', 'FY start'); put('Fiscal year', 'B2', FY_START);
  put('Fiscal year', 'A3', 'FY end'); put('Fiscal year', 'B3', '=DATE(YEAR(B2)+1,6,30)');
  put('Fiscal year', 'A4', 'Expected h/week'); put('Fiscal year', 'B4', 40);
  put('Fiscal year', 'A5', 'Workdays/week'); put('Fiscal year', 'B5', 5);
  const fyHeads = ['Week of (Sun)', 'Week ending (Sat)', 'Expected work hours', 'Actual work hours', 'Vacation days', 'Personal + holiday hours', 'Surplus / deficit', 'Running actual', 'Running expected', 'Running surplus / deficit', 'Expected override (optional)'];
  fyHeads.forEach((h, j) => put('Fiscal year', colLetter(j + 1) + '7', h));
  put('Fiscal year', 'B8', '=$B$2+MOD(6-WEEKDAY($B$2,2),7)');
  for (let i = 9; i <= 62; i++) put('Fiscal year', 'B' + i, `=IF(B${i - 1}="","",IF(B${i - 1}+7-6<=$B$3,B${i - 1}+7,""))`);
  for (let i = 8; i <= 62; i++) {
    const lo = `MAX($B${i}-6,$B$2)`, hi = `MIN($B${i},$B$3)`;
    put('Fiscal year', 'A' + i, `=IF(B${i}="","",B${i}-6)`);
    put('Fiscal year', 'D' + i, `=IF($B${i}="","",ROUND(SUMIFS(Entries!$E:$E,Entries!$B:$B,">="&${lo},Entries!$B:$B,"<="&${hi},Entries!$I:$I,"work")/60,2))`);
    put('Fiscal year', 'E' + i, `=IF($B${i}="","",COUNTIFS('Time off'!$A:$A,">="&${lo},'Time off'!$A:$A,"<="&${hi},'Time off'!$B:$B,"Vacation day"))`);
    put('Fiscal year', 'F' + i, `=IF($B${i}="","",SUMIFS('Time off'!$C:$C,'Time off'!$A:$A,">="&${lo},'Time off'!$A:$A,"<="&${hi},'Time off'!$B:$B,"Personal hours")+SUMIFS('Time off'!$C:$C,'Time off'!$A:$A,">="&${lo},'Time off'!$A:$A,"<="&${hi},'Time off'!$B:$B,"Holiday"))`);
    put('Fiscal year', 'C' + i, `=IF($B${i}="","",IF($K${i}<>"",$K${i},ROUND(MAX(0,IF(${hi}-${lo}<6,MIN($B$4,$B$4/$B$5*NETWORKDAYS(${lo},${hi})),$B$4)-$E${i}*($B$4/$B$5)-$F${i}),2)))`);
    put('Fiscal year', 'G' + i, `=IF(OR($B${i}="",$B${i}>TODAY()),"",ROUND($D${i}-$C${i},2))`);
    put('Fiscal year', 'H' + i, `=IF(OR($B${i}="",$B${i}>TODAY()),"",ROUND(SUMIFS(D$8:D$62,$B$8:$B$62,"<="&$B${i}),2))`);
    put('Fiscal year', 'I' + i, `=IF(OR($B${i}="",$B${i}>TODAY()),"",ROUND(SUMIFS(C$8:C$62,$B$8:$B$62,"<="&$B${i}),2))`);
    put('Fiscal year', 'J' + i, `=IF(OR($B${i}="",$B${i}>TODAY()),"",ROUND($H${i}-$I${i},2))`);
  }
  return tpl;
}

// Turn the coord map into values.batchUpdate payloads (one rectangle per tab).
function templateBatchData(tpl) {
  const out = [];
  for (const tab of TAB_NAMES) {
    const cells = tpl[tab] || {};
    let maxRow = 1, maxCol = 1;
    const parse = coord => { const m = coord.match(/^([A-Z]+)(\d+)$/); let n = 0; for (const ch of m[1]) n = n * 26 + ch.charCodeAt(0) - 64; return [+m[2], n]; };
    const parsed = {};
    for (const [coord, val] of Object.entries(cells)) {
      const [r, c] = parse(coord);
      parsed[r + ':' + c] = val;
      maxRow = Math.max(maxRow, r); maxCol = Math.max(maxCol, c);
    }
    const colLetter = n => { let s = ''; while (n > 0) { s = String.fromCharCode(65 + (n - 1) % 26) + s; n = Math.floor((n - 1) / 26); } return s; };
    const values = [];
    for (let r = 1; r <= maxRow; r++) {
      const row = [];
      for (let c = 1; c <= maxCol; c++) row.push(parsed[r + ':' + c] ?? '');
      values.push(row);
    }
    out.push({ range: `${qTab(tab)}A1:${colLetter(maxCol)}${maxRow}`, values });
  }
  return out;
}

function createSpreadsheetBody() {
  return { properties: { title: SHEET_TITLE }, sheets: TAB_NAMES.map(t => ({ properties: { title: t } })) };
}

// Freeze panes, date formats, and the Time off dropdown. ids: title -> sheetId.
function formattingRequests(ids) {
  const reqs = [];
  const freeze = (tab, rows, cols = 0) => reqs.push({ updateSheetProperties: { properties: { sheetId: ids[tab], gridProperties: { frozenRowCount: rows, ...(cols ? { frozenColumnCount: cols } : {}) } }, fields: 'gridProperties.frozenRowCount' + (cols ? ',gridProperties.frozenColumnCount' : '') } });
  freeze('Entries', 1); freeze('Time off', 1); freeze('Daily', 1); freeze('Weekly', 1, 2); freeze('Fiscal year', 7);
  const dateFmt = (tab, col1, row1, col2, row2) => reqs.push({ repeatCell: { range: { sheetId: ids[tab], startRowIndex: row1 - 1, endRowIndex: row2, startColumnIndex: col1 - 1, endColumnIndex: col2 }, cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } }, fields: 'userEnteredFormat.numberFormat' } });
  dateFmt('Daily', 1, 2, 1, 371);
  dateFmt('Weekly', 1, 2, 2, 56);
  dateFmt('Fiscal year', 2, 2, 2, 3);
  dateFmt('Fiscal year', 1, 8, 2, 62);
  reqs.push({ setDataValidation: { range: { sheetId: ids['Time off'], startRowIndex: 1, endRowIndex: 500, startColumnIndex: 1, endColumnIndex: 2 }, rule: { condition: { type: 'ONE_OF_LIST', values: ['Vacation day', 'Personal hours', 'Holiday'].map(v => ({ userEnteredValue: v })) }, strict: true, showCustomUi: true } } });
  return reqs;
}

// What a freshly signed-in device should do about existing app-created sheets.
function planJoin(candidates) {
  if (!candidates.length) return { action: 'create' };
  if (candidates.length === 1) return { action: 'offer', candidate: candidates[0] };
  return { action: 'choose', candidates };
}

if (typeof module !== 'undefined') {
  module.exports = { SHEETS_HEADERS, SHEETS_SCOPE, SHEET_TITLE, TAB_NAMES, entryToRow, rowToEntry, idRowMap, planUpserts, planDeletes, mergeAll, buildTemplate, templateBatchData, createSpreadsheetBody, formattingRequests, planJoin };
}

// ---- Browser-only wrapper ----
const WorkNotesSync = (() => {
  let tokenClient = null, token = null, sheetTabId = null, gsiLoading = null;

  function loadStore() {
    try { return Object.assign({ clientId: '', sheetId: '', pending: [], syncedIds: [], lastSync: '' }, JSON.parse(localStorage.getItem(SYNC_KEY) || '{}')); }
    catch { return { clientId: '', sheetId: '', pending: [], syncedIds: [], lastSync: '' }; }
  }
  function saveStore(s) { try { localStorage.setItem(SYNC_KEY, JSON.stringify(s)); } catch {} }

  const configured = () => !!loadStore().clientId;
  const linked = () => !!loadStore().sheetId;

  function loadGIS() {
    if (window.google?.accounts?.oauth2) return Promise.resolve();
    if (gsiLoading) return gsiLoading;
    gsiLoading = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = 'https://accounts.google.com/gsi/client';
      el.onload = () => resolve();
      el.onerror = () => reject(new Error('Could not load the Google sign-in library. Check the internet connection and any network filter.'));
      document.head.append(el);
    });
    return gsiLoading;
  }

  async function signIn() {
    const s = loadStore();
    if (!s.clientId) throw new Error('Paste the OAuth client ID first.');
    await loadGIS();
    tokenClient = tokenClient || window.google.accounts.oauth2.initTokenClient({
      client_id: s.clientId, scope: SHEETS_SCOPE, callback: () => {}
    });
    token = await new Promise((resolve, reject) => {
      tokenClient.callback = r => r.error ? reject(new Error(r.error_description || r.error)) : resolve(r.access_token);
      try { tokenClient.requestAccessToken({ prompt: 'consent' }); }
      catch { reject(new Error('Could not open Google sign-in.')); }
    });
    return true;
  }

  async function refreshToken() {
    token = await new Promise((resolve, reject) => {
      tokenClient.callback = r => r.error ? reject(new Error(r.error_description || r.error)) : resolve(r.access_token);
      try { tokenClient.requestAccessToken({ prompt: '' }); }
      catch { reject(new Error('Could not renew the Google sign-in.')); }
    });
  }

  function signOut() {
    if (token && window.google?.accounts?.oauth2) { try { window.google.accounts.oauth2.revoke(token, () => {}); } catch {} }
    token = null;
  }

  const isSignedIn = () => !!token;

  async function api(path, { method = 'GET', body, retry = true, sheetId, noSheet = false } = {}) {
    if (!token) throw new Error('Sign in with Google first.');
    const id = sheetId || loadStore().sheetId;
    if (!noSheet && !id) throw new Error('Create your sheet first.');
    const url = noSheet ? `https://sheets.googleapis.com/v4/spreadsheets${path}` : `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}${path}`;
    const res = await fetch(url, {
      method,
      headers: Object.assign({ Authorization: 'Bearer ' + token }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined
    });
    if (res.status === 401 && retry) { await refreshToken(); return api(path, { method, body, retry: false }); }
    if (!res.ok) {
      let detail = '';
      try { detail = (await res.json()).error.message || ''; } catch {}
      if (detail) throw new Error(detail);
      throw new Error('Google Sheets returned an error (' + res.status + ') with no Google error details, so the block likely happened before the request reached Google. On a filtered network, check that sheets.googleapis.com is allowed.');
    }
    return res.status === 204 ? {} : res.json();
  }

  const range = r => '/values/' + encodeURIComponent(r);

  // Diagnostic only: one authenticated GET, no token refresh, writes, or sync state changes.
  async function checkConnection() {
    if (!token) return 'Step: Google sign-in. Sign in first. No request sent.';
    const id = loadStore().sheetId;
    if (!id) return 'Step: Sheet link. No spreadsheet is linked. No request sent.';
    const path = range(qTab(SHEETS_TAB) + 'A1:J1');
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 12000);
    const prefix = 'Step: Read Entries header.';
    let summary = '';
    try {
      const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}${path}`, {
        method: 'GET', headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal: controller.signal
      });
      const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const standardTypes = ['application/json', 'application/problem+json', 'text/json', 'text/html', 'application/xhtml+xml', 'text/plain', 'text/xml', 'application/xml', 'application/octet-stream'];
      const safeType = !mime ? 'not provided' : standardTypes.includes(mime) ? mime : 'other (not shown)';
      summary = `${prefix} HTTP ${res.status}. Content type: ${safeType}.`;
      const body = (await res.text()).trim();
      if (!body) return `${summary} Response: empty.`;
      let parsed;
      let json = false;
      try { parsed = JSON.parse(body); json = true; } catch {}
      if (json) {
        const googleError = parsed?.error && typeof parsed.error.code === 'number' &&
          typeof parsed.error.message === 'string' && !!parsed.error.message.trim();
        if (googleError) return `${summary} Response: Google-style JSON error (message not shown).`;
        const googleRange = typeof parsed?.range === 'string' && parsed.majorDimension === 'ROWS';
        if (res.ok && googleRange) {
          const values = parsed.values?.[0];
          const matches = Array.isArray(values) && SHEETS_HEADERS.every((h, i) =>
            String(values[i] || '').trim().toLowerCase() === h.toLowerCase());
          return `${summary} Response: Google Sheets JSON. ${matches ? 'Expected header found.' : 'The header is missing or does not match.'}`;
        }
        return `${summary} Response: JSON without the expected Google Sheets details.`;
      }
      if (mime === 'text/html' || mime === 'application/xhtml+xml' || /^<(?:!doctype\s+html|html|head|body)\b/i.test(body)) {
        return `${summary} Response: HTML page, possibly a block or gateway error page.`;
      }
      return `${summary} Response: neither Google JSON nor an HTML page.`;
    } catch {
      if (summary) return `${summary} Response body could not be read${timedOut ? ' before the check timed out' : ''}.`;
      return `${prefix} No HTTP response was visible to the app. ${timedOut ? 'The check timed out.' : 'The request may have been blocked or the connection may have failed.'}`;
    } finally { clearTimeout(timeout); }
  }

  // Create the "Work Notes log" spreadsheet in the user's Drive and write the
  // whole template (tabs, headers, formulas, formats, dropdown) into it.
  // Find sheets this app previously created (visible under drive.file).
  async function findExistingSheets(retry = true) {
    if (!token) throw new Error('Sign in with Google first.');
    const q = encodeURIComponent(`name='${SHEET_TITLE}' and mimeType='application/vnd.google-apps.spreadsheet' and trashed=false`);
    const res = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,createdTime)&spaces=drive&orderBy=createdTime`, { headers: { Authorization: 'Bearer ' + token } });
    if (res.status === 401 && retry) { await refreshToken(); return findExistingSheets(false); }
    if (!res.ok) { let detail = ''; try { detail = (await res.json()).error.message || ''; } catch {} if (detail) throw new Error(detail); throw new Error('The Drive search for an existing sheet failed (' + res.status + ') with no Google error details, so the block likely happened before the request reached Google. On a filtered network, check that www.googleapis.com is allowed.'); }
    return (await res.json()).files || [];
  }

  function linkSheet(id) {
    const s = loadStore();
    s.sheetId = id;
    saveStore(s);
  }

  async function createWorkbook() {
    const made = await api('', { method: 'POST', body: createSpreadsheetBody(), noSheet: true });
    const id = made.spreadsheetId;
    const ids = Object.fromEntries(made.sheets.map(s => [s.properties.title, s.properties.sheetId]));
    await api('/values:batchUpdate', { method: 'POST', sheetId: id, body: { valueInputOption: 'USER_ENTERED', data: templateBatchData(buildTemplate()) } });
    await api(':batchUpdate', { method: 'POST', sheetId: id, body: { requests: formattingRequests(ids) } });
    const s = loadStore();
    s.sheetId = id;
    saveStore(s);
    return id;
  }

  async function tabId() {
    if (sheetTabId) return sheetTabId;
    const meta = await api('?fields=sheets.properties');
    const tab = (meta.sheets || []).find(x => x.properties.title === SHEETS_TAB);
    if (!tab) throw new Error('The sheet has no tab named "Entries". If you renamed it, rename it back.');
    sheetTabId = tab.properties.sheetId;
    return sheetTabId;
  }

  async function ensureHeaders() {
    const got = await api(range(qTab(SHEETS_TAB) + 'A1:J1'));
    const first = got.values && got.values[0] ? got.values[0] : [];
    const matches = SHEETS_HEADERS.every((h, i) => String(first[i] || '').trim().toLowerCase() === h.toLowerCase());
    if (!matches) {
      if (first.length && first.some(c => String(c).trim())) throw new Error('The Entries tab has a different header row. Fix row 1 by hand to match the template.');
      await api(range(qTab(SHEETS_TAB) + 'A1:J1') + '?valueInputOption=RAW', { method: 'PUT', body: { values: [SHEETS_HEADERS] } });
    }
    return true;
  }

  const readIds = async () => (await api(range(qTab(SHEETS_TAB) + 'A2:A'))).values || [];
  const readAll = async () => (await api(range(qTab(SHEETS_TAB) + 'A2:J'))).values || [];

  // Push queued local changes to the sheet.
  async function push(bucketName) {
    const s = loadStore();
    if (!s.pending.length) return { pushed: 0 };
    await ensureHeaders();
    const rowMap = idRowMap(await readIds());
    const dels = planDeletes(rowMap, s.pending.filter(o => o.op === 'delete').map(o => o.id));
    if (dels.length) {
      const id = await tabId();
      await api(':batchUpdate', { method: 'POST', body: { requests: dels.map(r => ({
        deleteDimension: { range: { sheetId: id, dimension: 'ROWS', startIndex: r - 1, endIndex: r } } })) } });
      for (const r of dels) for (const [k, v] of rowMap) if (v === r) rowMap.delete(k);
    }
    const upserts = s.pending.filter(o => o.op === 'upsert').map(o => o.entry);
    const { updates, appends } = planUpserts(rowMap, upserts, bucketName);
    for (const u of updates) {
      await api(range(`${qTab(SHEETS_TAB)}A${u.row}:J${u.row}`) + '?valueInputOption=USER_ENTERED', { method: 'PUT', body: { values: [u.values] } });
    }
    if (appends.length) {
      await api(range(qTab(SHEETS_TAB) + 'A1:J1') + '/append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS', { method: 'POST', body: { values: appends } });
    }
    const pushed = dels.length + upserts.length;
    s.syncedIds = [...new Set([...s.syncedIds, ...upserts.map(e => e.id)])].filter(id => !s.pending.some(o => o.op === 'delete' && o.id === id));
    s.pending = [];
    saveStore(s);
    return { pushed };
  }

  // Pull the sheet and merge it into the local log. Returns the merged list
  // and queues uploads for local-only entries; the caller persists the result.
  async function pull(localEntries) {
    await ensureHeaders();
    const rows = await readAll();
    const remote = rows.map(rowToEntry).filter(Boolean);
    const s = loadStore();
    const result = mergeAll(localEntries, remote, s.syncedIds, s.pending);
    for (const e of result.upload) s.pending.push({ op: 'upsert', entry: e });
    s.syncedIds = [...new Set([...s.syncedIds, ...remote.map(e => e.id)])].filter(id => !result.removed.includes(id));
    s.lastSync = new Date().toISOString();
    saveStore(s);
    return result;
  }

  function queue(op) {
    const s = loadStore();
    if (op.op === 'delete') s.pending = s.pending.filter(o => !(o.op === 'upsert' && o.entry.id === op.id));
    if (op.op === 'upsert') s.pending = s.pending.filter(o => !(o.op === 'upsert' && o.entry.id === op.entry.id));
    s.pending.push(op);
    saveStore(s);
  }

  return { loadStore, saveStore, configured, linked, signIn, signOut, isSignedIn, findExistingSheets, linkSheet, createWorkbook, ensureHeaders, push, pull, queue, checkConnection };
})();
