const assert = require('node:assert/strict');
global.BUCKETS = require('./parser').BUCKETS;
const { SHEETS_HEADERS, SHEETS_SCOPE, SHEET_TITLE, TAB_NAMES, entryToRow, rowToEntry, idRowMap, planUpserts, planDeletes, mergeAll, buildTemplate, templateBatchData, createSpreadsheetBody, formattingRequests, planJoin } = require('./sheets');
const bucketName = b => b === 'break' ? 'Break / non-work' : BUCKETS[+b - 1];

// 1. Round-trip a full work entry and a break entry.
const full = { id: 'a1', date: '2026-11-16', bucket: '2', mins: 95, detail: 'Sample: meeting with caterer', project: 'Banquet campaign (sample)', start: '09:15', end: '10:50', recorded: '2026-11-16T14:50:00.000Z' };
assert.deepEqual(entryToRow(full, bucketName),
  ['a1', '2026-11-16', '09:15', '10:50', 95, 'Fundraising campaign work', 'Banquet campaign (sample)', 'Sample: meeting with caterer', 'work', '2026-11-16T14:50:00.000Z']);
assert.deepEqual(rowToEntry(entryToRow(full, bucketName)), full);
const brk = { id: 'b2', date: '2026-11-16', bucket: 'break', mins: 30, detail: '', project: '', start: '', end: '', recorded: '' };
assert.deepEqual(entryToRow(brk, bucketName), ['b2', '2026-11-16', '', '', 30, 'Break / non-work', '', '', 'break', '']);
assert.deepEqual(rowToEntry(entryToRow(brk, bucketName)), brk);

// 2. Reject unusable rows instead of importing them.
assert.equal(rowToEntry(['', '2026-11-16', '', '', 30, 'Management', '', '', 'work', '']), null);
assert.equal(rowToEntry(['x', 'not-a-date', '', '', 30, 'Management', '', '', 'work', '']), null);
assert.equal(rowToEntry(['x', '2026-11-16', '', '', 'abc', 'Management', '', '', 'work', '']), null);
assert.equal(rowToEntry(['x', '2026-11-16', '', '', 30, 'Something else', '', '', 'work', '']), null);
// Bad clock strings fall back to empty rather than poisoning the entry.
assert.equal(rowToEntry(['x', '2026-11-16', '25:00', '', 30, 'Management', '', '', 'work', '']).start, '');

// 3. ID column maps to 1-based sheet rows (row 1 is the header).
const rows = [['a1'], ['b2'], ['c3']];
const map = idRowMap(rows);
assert.equal(map.get('a1'), 2);
assert.equal(map.get('c3'), 4);

// 4. Upserts split into updates (known ID) and appends (new ID).
const plan = planUpserts(map, [full, { ...brk, id: 'zz' }], bucketName);
assert.equal(plan.updates.length, 1);
assert.equal(plan.updates[0].row, 2);
assert.equal(plan.appends.length, 1);
assert.equal(plan.appends[0][0], 'zz');

// 5. Deletes come out highest row first.
assert.deepEqual(planDeletes(map, ['c3', 'a1', 'missing']), [4, 2]);

// 6. Merge: remote-only arrives, synced-but-gone drops, never-synced uploads,
//    pending local upsert wins, pending delete stays out.
const local = [
  { id: 'keep', date: '2026-11-16', bucket: '5', mins: 10, detail: '', project: '', start: '', end: '', recorded: '' },
  { id: 'gone', date: '2026-11-15', bucket: '5', mins: 10, detail: '', project: '', start: '', end: '', recorded: '' },
  { id: 'brand', date: '2026-11-17', bucket: '8', mins: 25, detail: '', project: '', start: '', end: '', recorded: '' },
  { id: 'edit', date: '2026-11-16', bucket: '3', mins: 99, detail: 'local edit', project: '', start: '', end: '', recorded: '' },
  { id: 'del', date: '2026-11-16', bucket: '3', mins: 5, detail: '', project: '', start: '', end: '', recorded: '' }
];
const remote = [
  { id: 'keep', date: '2026-11-16', bucket: '5', mins: 10, detail: '', project: '', start: '', end: '', recorded: '' },
  { id: 'fromSheet', date: '2026-11-18', bucket: '1', mins: 60, detail: '', project: '', start: '', end: '', recorded: '' },
  { id: 'edit', date: '2026-11-16', bucket: '3', mins: 40, detail: 'sheet copy', project: '', start: '', end: '', recorded: '' },
  { id: 'del', date: '2026-11-16', bucket: '3', mins: 5, detail: '', project: '', start: '', end: '', recorded: '' }
];
const syncedIds = ['keep', 'gone', 'edit', 'del'];
const pending = [{ op: 'upsert', entry: local.find(e => e.id === 'edit') }, { op: 'delete', id: 'del' }];
const { merged, upload, removed } = mergeAll(local, remote, syncedIds, pending);
const byId = Object.fromEntries(merged.map(e => [e.id, e]));
assert.deepEqual(Object.keys(byId).sort(), ['brand', 'edit', 'fromSheet', 'keep']);
assert.equal(byId.edit.mins, 99);            // pending local edit wins over the sheet copy
assert.equal(byId.fromSheet.mins, 60);       // row saved on the other device arrives
assert.deepEqual(upload.map(e => e.id), ['brand']);
assert.deepEqual(removed, ['gone']);         // deleted on the other device
// No pending ops: sheet wins over a synced local copy.
const clean = mergeAll([{ id: 'edit', date: '2026-11-16', bucket: '3', mins: 99, detail: '', project: '', start: '', end: '', recorded: '' }], remote, ['edit'], []);
assert.equal(clean.merged.find(e => e.id === 'edit').mins, 40);

assert.equal(SHEETS_HEADERS.length, 10);
console.log('8 sheets-sync checks passed');

// 7. The scope is per-file Drive access, never account-wide Sheets.
assert.equal(SHEETS_SCOPE, 'https://www.googleapis.com/auth/drive.file');

// 8. The app-written workbook matches the oracle-verified template cell for cell.
const { readFileSync } = require('fs');
const expected = JSON.parse(readFileSync('/downloads/worknotes/verify/template-formulas.json', 'utf8'));
const actual = buildTemplate();
const norm = v => (typeof v === 'number' ? v : String(v));
let diffs = 0;
for (const tab of TAB_NAMES) {
  const expCells = expected[tab] || {}, actCells = actual[tab] || {};
  for (const [coord, val] of Object.entries(expCells)) {
    if (!(coord in actCells) || norm(actCells[coord]) !== norm(val)) { if (diffs++ < 5) console.log(`DIFF ${tab}!${coord}: app=${JSON.stringify(actCells[coord])} xlsx=${JSON.stringify(val)}`); }
  }
  for (const coord of Object.keys(actCells)) {
    if (!(coord in expCells)) { if (diffs++ < 5) console.log(`EXTRA ${tab}!${coord}: ${JSON.stringify(actCells[coord])}`); }
  }
  console.log(`${tab}: ${Object.keys(expCells).length} cells`);
}
assert.equal(diffs, 0, 'app template and xlsx template differ');

// 9. Create body and formatting requests are well-formed.
const body = createSpreadsheetBody();
assert.deepEqual(body.sheets.map(s => s.properties.title), TAB_NAMES);
const reqs = formattingRequests(Object.fromEntries(TAB_NAMES.map((t, i) => [t, i + 1])));
assert.equal(reqs.filter(r => r.updateSheetProperties).length, 5);
assert.equal(reqs.filter(r => r.repeatCell).length, 4);
const dv = reqs.find(r => r.setDataValidation);
assert.deepEqual(dv.setDataValidation.rule.condition.values.map(v => v.userEnteredValue), ['Vacation day', 'Personal hours', 'Holiday']);
// batchUpdate rectangles cover every tab
const data = templateBatchData(actual);
assert.deepEqual(data.map(d => d.range.split('!')[0].replace(/'/g, '')), TAB_NAMES);
assert.equal(data.find(d => d.range.includes('Daily')).values.length, 371);

// 9b. Every A1 range single-quotes its sheet name: names with spaces
// ('Read me', 'Time off', 'Fiscal year') are rejected with HTTP 400 otherwise.
for (const d of data) assert.ok(d.range.startsWith("'"), 'unquoted range: ' + d.range);
console.log('range quoting checks passed');
console.log('5 template checks passed');

// 10. Second-device join decisions
assert.deepEqual(planJoin([]), { action: 'create' });
assert.deepEqual(planJoin([{ id: 'x', createdTime: '2026-12-15T00:00:00Z' }]), { action: 'offer', candidate: { id: 'x', createdTime: '2026-12-15T00:00:00Z' } });
assert.equal(planJoin([{ id: 'a' }, { id: 'b' }]).action, 'choose');
console.log('3 join checks passed');
