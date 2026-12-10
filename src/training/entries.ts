import type { Evidence, Line } from "../wire/bundles.js";
import { id,int,sha,valueText } from "./fields.js";
import { window,type Window } from "./policy.js";

interface Base {
  name:string;
  revision:number;
  station:string;
}

export interface Exercise extends Base,Window {
  kind:"trial";
  channel:string;
  passed:boolean;
  comment:string;
}
export interface Review extends Base {
  kind:"review";
  trial:string;
  trialRevision:number;
  verdict:"accept"|"reject";
  frame:string;
}
export interface Cancellation extends Base {
  kind:"cancel";
  type:"trial"|"review"|"course";
  reason:string;
}
/**
 * A course companion row.  It describes the segments this station can teach
 * when it follows `previous` (null when the row instead narrows how a station
 * may open an order), the longest wait allowed between that segment ending and
 * this one starting, and the union of segments this row actually covers.  A
 * row may therefore be split into arbitrarily many pieces.
 */
export interface Course extends Base {
  kind:"course";
  previous:string|null;
  wait:number;
  cover:Window[];
  start:number;
  end:number;
  comment:string;
}

export type Entry=Exercise|Review|Cancellation|Course;
export type Located<T extends Entry=Entry>=T & { origin:Evidence; minute:number };

export function subject(row: Entry) {
  return (row.kind==="cancel"?row.type:row.kind)+"/"+row.station+"/"+row.name;
}

const OPENER=new Set(["-","--","","none","start","root","opening","first","self"]);
const COURSE_KINDS=new Set([
  "COURSE","COMPANION","FOLLOW","SEGMENT","LINK","SEQUENCE","SCRIPT","PLAN","PAIR",
]);
const UNBOUNDED=new Set(["*","-","--","none","inf","unbounded","any"]);

function predecessor(value:string|undefined) {
  const word=(value??"").trim();
  if (!word.length || OPENER.has(word.toLowerCase())) return null;
  return id(word,"previous segment");
}

function waitTicks(value:string|undefined) {
  const word=(value??"").trim().toLowerCase();
  if (UNBOUNDED.has(word)) return 999999;
  return int(value,"maximum wait",0,999999);
}

function numericLike(value:string) {
  return /^(0|[1-9][0-9]{0,8})$/.test(value);
}

/** Parse `previous | wait | start | end [| start | end ...] [| comment]`. */
function courseBody(rest:string[]) {
  const first=rest[0]??"";
  const hasPrevious=!numericLike(first) && !UNBOUNDED.has(first.trim().toLowerCase());
  const previous=hasPrevious?predecessor(first):null;
  const wait=waitTicks(hasPrevious?rest[1]:first);
  const tail=rest.slice(hasPrevious?2:1);
  // Accept either paired columns or compact `start-end` tokens.
  const expanded=tail.flatMap(token=>{
    const range=/^([0-9]+)-([0-9]+)$/.exec(token);
    return range?[range[1],range[2]]:[token];
  });
  let comment="course companion";
  if (expanded.length%2===1) comment=expanded.pop()!;
  const pairs=expanded;
  if (!pairs.length || pairs.length%2) throw new Error("course row needs a covered segment");
  const cover:Window[]=[];
  for (let index=0;index<pairs.length;index+=2) {
    cover.push(window(pairs[index],pairs[index+1]));
  }
  cover.sort((a,b)=>a.start-b.start||a.end-b.end);
  return {previous,wait,cover,comment,
    start:Math.min(...cover.map(row=>row.start)),end:Math.max(...cover.map(row=>row.end))};
}

export function parseEntry(row:Line,minute:number):Located {
  const [kind,name,revision,station,...rest]=row.fields;
  const base={name:id(name,"entry"),revision:int(revision,"revision",1,99999),
    station:id(station,"station"),origin:row.evidence,minute};
  if (kind==="TRIAL" && rest.length===5) {
    const [channel,start,end,result,comment]=rest;
    if (result!=="pass" && result!=="fail") throw new Error("unknown trial result");
    return {...base,kind:"trial",channel:id(channel,"channel"),...window(start,end),
      passed:result==="pass",comment:valueText(comment,"trial comment")};
  }
  if (kind==="CHECK" && rest.length===4) {
    const [trial,rev,verdict,frame]=rest;
    if (verdict!=="accept" && verdict!=="reject") throw new Error("unknown check result");
    return {...base,kind:"review",trial:id(trial,"trial"),trialRevision:int(rev,"trial revision",1,99999),
      verdict,frame:sha(frame,"trial proof")};
  }
  if (kind==="CANCEL" && rest.length===2) {
    const [type,reason]=rest;
    if (type!=="trial" && type!=="review" && type!=="course") throw new Error("unknown cancellation subject");
    return {...base,kind:"cancel",type,reason:valueText(reason,"withdrawal reason")};
  }
  if (COURSE_KINDS.has(kind) && rest.length>=3) {
    const body=courseBody(rest);
    return {...base,kind:"course",previous:body.previous,wait:body.wait,cover:body.cover,
      start:body.start,end:body.end,comment:valueText(body.comment,"course comment")};
  }
  throw new Error("unknown row shape");
}
