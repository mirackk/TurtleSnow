import { weatherStore } from './weather-store.js';
import { saveReport } from './archive.js';
const brightonURL='https://www.brightonresort.com/api/reportpal?resortName=br&useReportPal=true';
const number=(v,max=1500)=>v!==null&&v!==undefined&&String(v).trim()!==''&&Number.isFinite(Number(v))&&Number(v)>=0&&Number(v)<=max?Number(v):null;
export function parseBrighton(d){
 if(d.name!=='Brighton'||!Number.isFinite(Date.parse(d.updated)))throw Error('Invalid official report');
 const l=d.currentConditions?.resortLocations?.location?.find(l=>l.name==='Brighton');if(!l)throw Error('Missing location');
 const snow=field=>{const inches=number(l[field]?.inches,600);return inches===null?number(l[field]?.centimeters):Math.round(inches*254)/100};
 const values={snow24Cm:snow('snow24Hours'),snow48Cm:snow('snow48Hours'),snow72Cm:snow('snow72Hours'),snow7DaysCm:snow('snow7Days'),seasonSnowCm:snow('snowSeasonTotal')};
 const qualityIssues=[];
 for(const [short,long] of [['snow24Cm','snow48Cm'],['snow24Cm','snow72Cm'],['snow24Cm','snow7DaysCm'],['snow48Cm','snow72Cm'],['snow48Cm','snow7DaysCm'],['snow72Cm','snow7DaysCm']]) {
  if(values[short]!==null&&values[long]!==null&&values[short]>values[long])qualityIssues.push(`${long}_lower_than_${short}`);
 }
 return {source:'Brighton official snow report',url:'https://www.brightonresort.com/conditions',reportedAt:d.updated,reportedAtUTC:new Date(d.updated).toISOString(),
  reportingWindow:'rolling fields; measurement cutoff not independently verified',measurementCutoffVerified:false,
  sourceUpdatedAt:new Date(d.updated).toISOString(),sourceTimestampMeaning:'general report update; not a verified snow measurement cutoff',
  baseCm:number(l.base?.centimeters),...values,qualityIssues,
  status:['Open','Closed'].includes(d.operations?.resortStatus)?d.operations.resortStatus:'unknown'};
}
export function parseAlta(html){
 const match=html.match(/window\.Alta\s*=\s*({[\s\S]*?});\s*<\/script>/);if(!match)throw Error('Missing official report');const d=JSON.parse(match[1]),c=d.conditions,s=d.seasonal;if(!c||!s||!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(c.dated_at))throw Error('Invalid report');
 return {source:'Alta official snow report',url:'https://www.alta.com/weather',reportedAt:c.dated_at+' America/Denver',baseCm:s.show_base_depth?convert(c.base_depth):null,snow24Cm:s.show_24hr_snow?convert(c.last24):null,snow48Cm:null,status:s.is_winter?'unknown':'outside_winter',seasonHidden:!s.show_base_depth&&!s.show_24hr_snow};
}
function convert(n){const v=number(n,600);return v===null?null:Math.round(v*2.54*10)/10}
export async function refreshReports(env,fetcher=fetch,now=()=>new Date()){
 for(const [key,url,parser] of [['brighton',brightonURL,parseBrighton],['alta','https://www.alta.com/weather',parseAlta]]){
  try{const r=await fetcher(url,{signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('Report unavailable');const report=parser(key==='brighton'?await r.json():await r.text());await saveReport(env,key,{...report,fetchedAt:now().toISOString()});
   if(key==='brighton'&&env.WEATHER_DB)await cacheWeek(env,report.reportedAtUTC).catch(()=>console.error('Brighton report history unavailable'));
  }
  catch{await weatherStore(env).put('report-status:'+key,JSON.stringify({ok:false}));console.error('Official report refresh failed: '+key)}
 }
}

// Report dates label rolling observations, not midnight-to-midnight totals.
export function reportWeek(rows,anchor){
 const local=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Denver',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});
 const parts=stamp=>Object.fromEntries(local.formatToParts(new Date(stamp)).map(p=>[p.type,p.value]));
 const date=p=>[p.year,p.month,p.day].join('-');
 const last=date(parts(anchor)), latest=new Map();
 for(const row of rows){
  const p=JSON.parse(row.payload), stamp=p.reportedAtUTC;
  if(!Number.isFinite(Date.parse(stamp))||Date.parse(stamp)>Date.parse(anchor))continue;
  const t=parts(stamp);
  if(+t.hour<5)continue; // Overnight operations updates often repeat yesterday's report.
  latest.set(date(t),p);
 }
 return Array.from({length:7},(_,i)=>{
  const day=new Date(Date.parse(last)-(6-i)*86400000).toISOString().slice(0,10);
  const p=latest.get(day),v=p?.snow24Cm;
  return {day,cm:Number.isFinite(v)&&v>=0?v:null,reportedAt:p?.reportedAtUTC??null,issues:p?.qualityIssues??[]};
 });
}
export const weekSQL="SELECT payload FROM report_archive WHERE resort='brighton' AND reported_at>=? ORDER BY reported_at,last_seen_at";
export async function cacheWeek(env,anchor){
 const {results}=await env.WEATHER_DB.prepare(weekSQL).bind(new Date(Date.parse(anchor)-8*86400000).toISOString()).all();
 await weatherStore(env).put('report-week:brighton',JSON.stringify({anchor,days:reportWeek(results,anchor)}));
}
