'use strict';
// Deterministic suggestions. A suggestion never writes to the log.
const BUCKETS = ['Development work','Fundraising campaign work','Management','Miscellaneous school leadership','Admin tasks','Operations','Building','Finance','Board','Community relations','Professional development','General office / staff support','Planning'];
const EXAMPLES = [
 {name:'Correction and remainder',text:'I worked from 9:15, actually 9 am, to 11:30 am. 20 minutes helping a colleague, then 1 hour 15 minutes management, then 15 minutes break. Put the remainder in admin.'},
 {name:'After midnight',text:'From 10:45 pm to 12:30 am I did finance. Then 20 minutes of admin.'},
 {name:'Unclear split',text:'From 1 pm to 2:30 pm, a mix of development and admin. About half an hour on campaign prep. Another 20 minutes on something I need to look up.'},
 {name:'Separate evening block',text:'I worked 10 am to 12 pm and 8 pm to 9 pm. Half an hour of staff support, 1 hour management, and 30 minutes break. Tonight 45 minutes finance and 15 minutes admin.'}
];
const WORDS = Object.fromEntries('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(' ').map((s,i)=>[s,i]));
Object.assign(WORDS,{thirty:30,forty:40,fifty:50,sixty:60,ninety:90});
function normalize(s){return s.toLowerCase().replace(/\b([ap])\.?\s*m\b/g,'$1m').replace(/[–—]/g,' to ').replace(/\b(?:a|one) and a half hours?\b/g,'1.5 hours').replace(/\b(?:half an hour|a half hour|half hour)\b/g,'30 minutes').replace(/\b(?:a quarter of an hour|quarter hour)\b/g,'15 minutes').replace(/\b(?:an|a) hour\b/g,'1 hour').replace(/\b(a|an) minute\b/g,'1 minute').replace(/\b(twenty|thirty|forty|fifty)[ -](one|two|three|four|five|six|seven|eight|nine)\b/g,(_,a,b)=>WORDS[a]+WORDS[b]).replace(new RegExp('\\b('+Object.keys(WORDS).join('|')+')\\b','g'),w=>WORDS[w]);}
const clockPat='(?:midnight|noon|(?:1[0-2]|0?[1-9])(?::[0-5]\\d)?\\s*(?:am|pm)?)';
function readClock(s){if(s==='midnight')return [0];if(s==='noon')return [720];let m=s.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);if(!m)return [];let n=(+m[1]%12)*60+(+m[2]||0);return m[3]?[n+(m[3]==='pm'?720:0)]:[n,n+720];}
function parseRange(a,b){let pairs=[];for(const start of readClock(a))for(const stop of readClock(b)){let delta=(stop-start+1440)%1440;if(delta>0&&(readClock(a).length===1&&readClock(b).length===1||delta<=720))pairs.push([start,start+delta]);} if (pairs.length===1) return pairs[0]; return null;}
function isoShift(day,n){let d=new Date(day+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);}
function categories(t){let explicit=[...t.matchAll(/(?:#\s*|\b(?:bucket|category|number)\s+)(1[0-3]|[1-9])(?![\d:])/g)].map(x=>+x[1]);if(explicit.length)return [...new Set(explicit)];
 const rules=[/\b(development work|development|donor outreach)\b/,/\b(campaign|ad book|banquet|dinner video)\b/,/\b(management|direct reports?)\b/,/\b(school leadership|leadership)\b/,/\b(admin|administration|my own office work|office tasks)\b/,/\b(operations|ops)\b/,/\b(building|facilities)\b/,/\b(finance|fiscal|bookkeeping|budget)\b/,/\b(board)\b/,/\b(community relations|community outreach)\b/,/\b(professional development|training)\b/,/\b(staff support|staff check[- ]?ins?|general office|help(?:ing|ed)? (?:a |my )?(?:colleagues?|staff)|colleague asked)\b/,/\b(planning)\b/];
 let hits=rules.map((r,i)=>r.test(t)?i+1:0).filter(Boolean);if(hits.includes(11)&&!/\bdevelopment work\b/.test(t))hits=hits.filter(x=>x!==1);if(hits.includes(2)&&!/\band planning\b/.test(t))hits=hits.filter(x=>x!==13);return hits;}
function duration(t){const pats=[...t.matchAll(/\b(\d+(?:\.\d+)?)\s*(hours?|hrs?|minutes?|mins?)\b(?:\s*(?:and\s+)?(\d+(?:\.\d+)?)(?:\s*(?:minutes?|mins?)\b)?(?![\d.:]))?/g)];if(!pats.length)return null;if(pats.length>1)return NaN;let [,n,u,m]=pats[0];return Math.round(+n*(u[0]==='h'?60:1)+(u[0]==='h'?+m||0:0));}

 // Dictation rarely adds punctuation. Inside each sentence, split a list of
 // "duration + what it was" segments even without commas: cut before a new
 // duration when what came before already holds a duration, or is a workday
 // window ("I worked from X to Y" with no category of its own). Never cut a
 // compound duration ("1 hour 15 minutes"), and cut before a remainder phrase
 // ("and the rest development") so it can resolve against the window.
 function splitFurther(bit){
  bit=bit.replace(/^and\s+/,'');
  if(!bit)return[];
  const durRe=/\b(?:(?:about|roughly|approximately|around)\s+)?\d+(?:\.\d+)?\s*(?:hours?|hrs?|minutes?|mins?)\b/g;
  const rangeRe=new RegExp(clockPat+'\\s*(?:to|until|through|-)\\s*'+clockPat);
  const cuts=[0];let m;
  while((m=durRe.exec(bit))){
   const before=bit.slice(0,m.index).trim();
   if(!before)continue;
   if(/\d+(?:\.\d+)?\s*(?:hours?|hrs?)\s*(?:and\s*)?$/.test(before))continue;
   const hasDuration=/\d+(?:\.\d+)?\s*(?:hours?|hrs?|minutes?|mins?)\b/.test(before);
   const windowish=rangeRe.test(before)&&/\b(worked|workday|at work)\b/.test(before)&&!categories(before).length&&!/\b(break|lunch|errands?)\b/.test(before);
   if(hasDuration||windowish)cuts.push(m.index);
  }
  const rm=bit.match(/\b(?:and\s+)?(?:put\s+)?the\s+(?:remainder|remaining|rest)\b/);
  if(rm&&rm.index>0&&bit.slice(0,rm.index).trim())cuts.push(rm.index);
  const sorted=[...new Set(cuts)].sort((a,b)=>a-b),out=[];
  for(let i=0;i<sorted.length;i++){
   const seg=bit.slice(sorted[i],sorted[i+1]).trim().replace(/^(?:and\s+)?then\s+/,'').replace(/^and\s+/,'');
   if(seg)out.push(seg);
  }
  return out;
 }
function drafts(input,day){let src=normalize(input),rows=[], windows=[], notices=[];let baseDay=day, crossed=false;
 // Keep familiar corrections when the replacement is explicit; don't infer reversed or vague corrections.
 src=src.replace(new RegExp('('+clockPat+')\\s*(?:,\\s*actually\\s+|,\\s*no,?\\s*|\\s+to\\s+let[’\']?s say\\s+)('+clockPat+')(?=\\s*(?:to|until|[-,.;]|$))','g'),'$2').replace(/\b(am|pm)\s*,\s*(?=to\b|until\b)/g,'$1 ');
 src=src.replace(/\b(today|yesterday|last night|on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)),\s*/g,'$1 ');
 let bits=src.split(/(?:\r?\n|;|(?<!\d)\.(?=\s|$)|(?<=\d)\.(?!\d)|,\s*(?=(?:and\s+)?then\b)|(?<!\b(?:am|pm|noon|midnight))(?<![\d:]),\s*(?=(?:about\s+)?\d+(?:\.\d+)?\s+(?:hours?|minutes?)\b)|\s+(?:and\s+)?then\b\s*|,?\s+and\s+(?=(?:from\s+)?\d+(?:\.\d+)?\s+(?:hours?|minutes?)\b))/).map(s=>s.trim().replace(/^(?:and\s+)?then\s+/,'')).filter(Boolean);
 bits=[].concat(...bits.map(splitFurther));
 const rr=new RegExp('(?:\\bfrom\\s+)?\\b('+clockPat+')\\s*(?:\\bto\\b|\\buntil\\b|\\bthrough\\b|-)\\s*('+clockPat+')(?![\\d:])','g');
 for(const text of bits){let matches=[...text.matchAll(rr)].filter(m=>!/^\s*(?:hours?|minutes?|mins?|hrs?)\b/.test(text.slice(m.index+m[0].length)));let cats=categories(text),mins=duration(text),nonwork=/\b(break|lunch|errands?|personal time|personal matter|nonwork|non-work)\b/.test(text),rest=/\b(remainder|remaining|rest of (?:the|that)|the rest)\b/.test(text);let date=/\b(yesterday|last night)\b/.test(text)?isoShift(baseDay,-1):baseDay;
 let namedDate=/\b(?:last week|(?:on |last )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/.test(text);if(namedDate){date='';notices.push('Check the date for: '+text);}
 if(/\b(?:actually|rather|instead|i mean|not sure|not )\b/.test(text)) notices.push('Check the correction or uncertainty in: '+text);
 if(matches.length&&cats.length===0&&!nonwork&&!rest&&/\b(worked|workday|at work)\b/.test(text)){for(let m of matches)windows.push({date, pair:parseRange(m[1],m[2]), text:m[0]});if(matches.some(m=>!parseRange(m[1],m[2])))notices.push('Add AM/PM to the workday window before allocating any remainder.');continue;}
 let flags=[], pair=matches.length===1?parseRange(matches[0][1],matches[0][2]):null;
 let bucket=cats.length===1&&!nonwork?String(cats[0]):nonwork&&!cats.length?'break':'';
 if(!bucket)flags.push(cats.length?'Choose one bucket or split this line.':'Choose a bucket.');
 if(matches.length>1){flags.push('Multiple time ranges. Split this line if needed.');mins=null;}
 if(matches.length===1&&!pair){flags.push('Check AM/PM for this range.');mins=null;}
 if(pair){if(Number.isFinite(mins)&&mins!==pair[1]-pair[0]){flags.push('Spoken duration and clock times differ. Enter the time to count.');mins=null;}else mins=pair[1]-pair[0];}
 if(crossed&&!/\b(today|yesterday|last night)\b/.test(text)){date='';flags.push('Choose the date for this entry after the midnight block.');}
 if(pair&&pair[1]>=1440&&!date){flags.push('Choose a date and split this overnight range into two days.');mins=null;}
 if(rest)mins=null;
 if(/\b(about|roughly|ish|maybe|approximately)\b/.test(text))flags.push('Estimated. Check the time.');
 if((nonwork&&cats.length)||cats.length>1)mins=null;
 if(!rest&&(!Number.isFinite(mins)||mins<=0||mins>1440)){if(!flags.some(f=>/range|duration|split/i.test(f)))flags.push('Enter minutes.');mins=null;}
 const time=pair?`${fmtClock(pair[0])} to ${fmtClock(pair[1])}${pair[1]>=1440?' next day':''}`:'';
 if(pair&&pair[1]>=1440&&Number.isFinite(mins)&&bucket&&date){crossed=true;const first=1440-pair[0];rows.push({date,bucket,mins:first,text,flags,time,start:hhmm(pair[0]),end:''});if(pair[1]>1440)rows.push({date:isoShift(date,1),bucket,mins:pair[1]-1440,text,flags:[...flags],time:'After midnight',start:'',end:hhmm(pair[1]-1440)});continue;}
 const inDay=pair&&pair[1]<=1440;
 rows.push({date,bucket,mins,text,flags,time,rest,start:inDay?hhmm(pair[0]):'',end:inDay?hhmm(pair[1]):''});
 }
 for(const r of rows.filter(x=>x.rest)){let applicable=windows.filter(w=>w.date===r.date),other=rows.filter(x=>x!==r&&x.date===r.date);if(applicable.length===1&&applicable[0].pair&&applicable[0].pair[1]<=1440&&other.every(x=>!x.rest&&x.bucket&&Number.isFinite(x.mins))){let [a,b]=applicable[0].pair,remaining=b-a-other.reduce((n,x)=>n+x.mins,0);if(remaining>0){r.mins=remaining;r.flags.push('Remainder after listed work and breaks.');continue;}}r.flags.push('Remainder unclear. Enter minutes after checking work and breaks.');}
 if(windows.length&&rows.length)notices.push('Workday windows are context, not extra logged time. Check that drafts and breaks match your note.');
 if(windows.length&&!rows.length)notices.push('Workday window found. Add at least one entry and choose a bucket.');
 if(rows.some(r=>r.time&&r.time.includes('next day')))notices.push('Timed entries that cross midnight are split. Check the date of any later duration-only line.');
 return {rows,notices:[...new Set(notices)]};
}
function fmtClock(n){let h=Math.floor((n%1440)/60),m=n%60;return `${h%12||12}:${String(m).padStart(2,'0')} ${h<12?'AM':'PM'}`;}
function hhmm(n){return `${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`;}
if(typeof module!=='undefined')module.exports={BUCKETS, EXAMPLES, drafts, isoShift, hhmm};
