const assert=require('node:assert/strict');
const {BUCKETS,drafts,EXAMPLES}=require('./parser');
const day='2026-12-14', parse=s=>drafts(s,day), small=s=>parse(s).rows.map(({bucket,mins,date})=>[bucket,mins,date]);
assert.equal(BUCKETS.length,13);
assert.deepEqual(small(EXAMPLES[0].text),[['12',20,day],['3',75,day],['break',15,day],['5',40,day]]);
assert.deepEqual(small(EXAMPLES[1].text),[['8',75,day],['8',30,'2026-12-15'],['5',20,'']]);
assert.deepEqual(small(EXAMPLES[2].text),[['',null,day],['2',30,day],['',20,day]]);
assert.deepEqual(small(EXAMPLES[3].text),[['12',30,day],['3',60,day],['break',30,day],['8',45,day],['5',15,day]]);
assert.deepEqual(small('Last night 30 minutes admin. Today 1.5 hours finance.'),[['5',30,'2026-12-13'],['8',90,day]]);
assert.deepEqual(small('10 to 11 management'),[['3',null,day]]);
assert.deepEqual(small('I worked from 9 am to 11 am. 30 minutes finance.'),[['8',30,day]]);
assert.deepEqual(small('I worked from 9 am to 11 am and 8 pm to 9 pm. Remainder admin.'),[['5',null,day]]);
assert.deepEqual(small('20 minutes of ad book planning. 15 minutes of professional development. 30 minutes of my own office work.'),[['2',20,day],['11',15,day],['5',30,day]]);
assert.deepEqual(small('30 minutes of errands. 25 minutes of number 13.'),[['break',30,day],['13',25,day]]);
assert.deepEqual(small('On Friday, 30 minutes admin.'),[['5',30,'']]);
assert.deepEqual(small('From 10 pm to midnight, board.'),[['9',120,day]]);
assert.deepEqual(small('From 1 pm to 2 pm, 20 minutes admin.'),[['5',null,day]]);
assert.deepEqual(small('From 10 pm to 1 am, finance. From 1 am to 2 am, admin.'),[['8',120,day],['8',60,'2026-12-15'],['5',60,'']]);
// Dictation usually arrives without punctuation. The same content must split
// into the same entries as the punctuated original sample.
assert.deepEqual(small('I worked from 9:15, actually 9 am to 11:30 am 20 minutes helping a colleague 1 hour 15 minutes management 15 minutes break put the remainder in admin'),[['12',20,day],['3',75,day],['break',15,day],['5',40,day]]);
assert.deepEqual(small('I worked from 9 am to 5 pm today 2 hours management 1 hour admin 30 minutes break and the rest development'),[['3',120,day],['5',60,day],['break',30,day],['1',270,day]]);
// A compound duration never splits: "1 hour 15 minutes" stays one segment.
assert.deepEqual(small('about 1 hour 15 minutes management then 20 minutes break'),[['3',75,day],['break',20,day]]);
// A workday window followed by one duration still splits, matching the punctuated form.
assert.deepEqual(small('I worked from 9 am to 11 am 30 minutes finance'),[['8',30,day]]);
// A range plus a single duration without a window phrase stays together and keeps the ambiguity flag.
const amb=parse('from 1 pm to 2 pm 20 minutes admin');
assert.equal(amb.rows.length,1);
assert.ok(amb.rows[0].flags.some(f=>f.includes('differ')));
console.log('20 parser checks passed');
