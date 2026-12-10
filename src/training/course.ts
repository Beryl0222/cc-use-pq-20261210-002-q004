import type { CourseDecision } from "./approval.js";
import type { Evidence } from "../wire/bundles.js";
import type { Course, Located } from "./entries.js";
import type { StationView } from "./coverage.js";
import { lex } from "./fields.js";
import { gaps,joinWindows,overlap,type Order,type Rules,type Window } from "./policy.js";

/**
 * Course companions.
 *
 * Each station is still proven only by its own independent two-lane pass, so
 * companions never change which trials are accepted: station previews,
 * two-lane intervals and accepted observations stay exactly as they were.
 *
 * A COURSE row adds teachable slices at one station.  It names the preceding
 * segment it may follow ("-" when it instead constrains where a station may
 * open an order), the longest wait allowed between that segment finishing and
 * this one starting, and one or more covered ranges.  The preceding segment may
 * be named by a station (any of its slices), by another companion, or by the
 * exact trial that backs an opening station.
 *
 * A covered range is intersected with the station's own two-lane pass.  Every
 * resulting backed piece can host a lesson of the required duration, so one
 * row may be split arbitrarily and several rows at one station may cover
 * different ranges, predecessors and waits.
 *
 * Each published order is evaluated on its own: a complete set in one order
 * never qualifies a station for the other order.
 */

/** Inclusive integer tick range. */
interface Span { lo:number; hi:number }

interface Piece {
  start:number;
  end:number;
  wait:number|null;
  /** Names this slice answers to: its companion name, or its backing trials. */
  labels:string[];
  revision:number|null;
  previous:string|null;
  declared:Window|null;
  uncovered:Window[];
  backed:boolean;
  why:string|null;
  origin:Evidence|null;
}

export interface Segment extends Window {
  /** Primary name: the companion name, or the first backing trial of an opener. */
  name:string|null;
  labels:string[];
  revision:number|null;
  previous:string|null;
  wait:number|null;
  declared:Window|null;
  uncovered:Window[];
  backed:boolean;
  /** A lesson of the required duration fits this backed piece. */
  usable:boolean;
  /** This lesson can be reached from a valid start of the order. */
  reachable:boolean;
  /** This lesson sits inside a complete run of the order. */
  applicable:boolean;
  reason:string|null;
  origin:Evidence|null;
}

export interface PositionView {
  position:number;
  station:string;
  previous:string|null;
  /** Some backed piece at this station can host a lesson. */
  ready:boolean;
  /** Some lesson here belongs to a complete run of this order. */
  applicable:boolean;
  /** Lesson start ticks reachable from some valid start. */
  reachable:Window[];
  /** Lesson start ticks inside a complete run. */
  starts:Window[];
  segments:Segment[];
  reason:string|null;
}

export interface OrderGap {
  position:number;
  station:string;
  previous:string|null;
  reason:string;
  detail:string;
  /** Receipt cutoff at which this gap was observed. */
  cutoff:number;
}

export interface OrderView {
  id:string;
  stations:string[];
  complete:boolean;
  /** Start ticks for the opening lesson that lead to a complete run. */
  start:Window[];
  earliest:number|null;
  /** Start ticks that reach as far as this order currently can. */
  partialStart:Window[];
  /** Highest station index reachable from some start. */
  reachesThrough:number;
  /** First station that cannot be reached at all, or null when complete. */
  blockedAt:number|null;
  blocked:OrderGap|null;
  missing:OrderGap[];
  positions:PositionView[];
}

export interface CourseRecord {
  name:string;
  revision:number;
  station:string;
  previous:string|null;
  wait:number;
  coverage:Window[];
  receipt:number;
  origin:Evidence;
}

export interface CourseView {
  cutoff:number;
  scope:Window;
  /** Shared with the station desk: the ordinary two-lane line summary. */
  line:{shared:Window[];best:Window|null;duration:number;unavailable:Window[]};
  /** Shared with the station desk: unchanged station intervals. */
  stations:{station:string;intervals:Window[];missing:Window[]}[];
  orders:OrderView[];
  records:CourseRecord[];
}

const NOTES:Record<string,string>={
  no_two_lane_pass:"station has no independent two-lane pass inside the scope",
  no_companion:"no live course companion exists for this station at this cutoff",
  wrong_predecessor:"companions exist but none applies after the preceding segment",
  outside_scope:"course companion coverage lies outside the asked window",
  coverage_unbacked:"declared coverage is not backed by the station's two-lane pass",
  too_short:"backed coverage is shorter than the required duration",
  earlier_missing:"an earlier station in this order cannot be reached",
  wait_exceeded:"no lesson start remains inside the maximum wait after the preceding segment",
  successor_missing:"this lesson is reachable, but a later station in this order is not",
};

function merge(spans:Span[]):Span[] {
  const rows=spans.filter(row=>row.hi>=row.lo).sort((a,b)=>a.lo-b.lo||a.hi-b.hi);
  const out:Span[]=[];
  for (const row of rows) {
    const last=out.at(-1);
    if (last && row.lo<=last.hi+1) last.hi=Math.max(last.hi,row.hi);
    else out.push({lo:row.lo,hi:row.hi});
  }
  return out;
}

function meet(a:Span[]|undefined,b:Span[]|undefined):Span[] {
  if (!a?.length || !b?.length) return [];
  const out:Span[]=[];
  for (const left of a) for (const right of b) {
    const lo=Math.max(left.lo,right.lo),hi=Math.min(left.hi,right.hi);
    if (lo<=hi) out.push({lo,hi});
  }
  return merge(out);
}

function shift(spans:Span[],by:number):Span[] {
  return merge(spans.map(row=>({lo:row.lo+by,hi:row.hi+by})));
}

/** Ticks reachable by waiting up to `wait` ticks after some tick in `spans`. */
function dilate(spans:Span[],wait:number):Span[] {
  return merge(spans.map(row=>({lo:row.lo,hi:row.hi+wait})));
}

function windows(spans:Span[]):Window[] {
  return merge(spans).map(row=>({start:row.lo,end:row.hi+1}));
}

function union(per:Span[][]):Span[] {
  return merge(per.flat());
}

/**
 * One companion row clipped to the asked window and to the station's own pass.
 * Each covered range is handled separately so a row can list several slices.
 */
function piece(record:Located<Course>,support:Window[],scope:Window):Piece[] {
  const base={labels:[record.name],revision:record.revision,previous:record.previous,
    wait:record.wait,origin:record.origin};
  const output:Piece[]=[];
  for (const declared of record.cover) {
    const asked=overlap(declared,scope);
    if (!asked) {
      output.push({start:declared.start,end:declared.end,...base,declared,uncovered:[],
        backed:false,why:"outside_scope"});
      continue;
    }
    const backed=joinWindows(support.flatMap(row=>{
      const part=overlap(row,asked);
      return part?[part]:[];
    }));
    if (!backed.length) {
      output.push({...asked,...base,declared,uncovered:[],backed:false,why:"coverage_unbacked"});
      continue;
    }
    const uncovered=gaps(asked,backed);
    for (const row of backed) {
      output.push({...row,...base,declared,uncovered,backed:true,
        why:uncovered.length?"partly_unbacked":null});
    }
  }
  return output;
}

/**
 * A station that opens an order stands on its own two-lane pass.  Each pair is
 * kept separate so a later companion may name the exact trials it follows.
 */
function bareIntervals(view:StationView|undefined,scope:Window):Piece[] {
  if (!view) return [];
  const base={wait:null,revision:null,previous:null,declared:null,uncovered:[],
    backed:true,why:null,origin:null};
  // One piece per pair, clipped to the scope, so each piece names real trials.
  return view.pairs.flatMap(pair=>{
    const part=overlap(pair,scope);
    if (!part) return [];
    return [{start:part.start,end:part.end,
      labels:pair.trials.filter((row):row is string=>!!row),...base}];
  }).sort((a,b)=>a.start-b.start||a.end-b.end);
}

function column(records:Located<Course>[],view:StationView|undefined,scope:Window,
  station:string,first:boolean):Piece[] {
  const at=records.filter(row=>row.station===station);
  if (!first) {
    return at.filter(row=>row.previous!==null).flatMap(row=>piece(row,view?.intervals??[],scope))
      .sort((a,b)=>a.start-b.start||a.end-b.end||lex(a.labels[0]??"",b.labels[0]??""));
  }
  const openers=at.filter(row=>row.previous===null);
  if (!openers.length) return bareIntervals(view,scope);
  return openers.flatMap(row=>piece(row,view?.intervals??[],scope))
    .sort((a,b)=>a.start-b.start||a.end-b.end||lex(a.labels[0]??"",b.labels[0]??""));
}

/** Lesson start ticks that fit a backed piece, or null when it is too short. */
function slot(row:Piece,required:number):Span|null {
  return row.backed && row.end-row.start>=required?{lo:row.start,hi:row.end-required}:null;
}

/** Does `next` accept `prior` as its immediately preceding segment? */
function follows(next:Piece,prior:Piece|null,previousStation:string|null):boolean {
  if (next.previous===null) return previousStation===null;
  if (previousStation===null) return false;
  if (next.previous===previousStation) return true;
  return prior!==null && prior.labels.includes(next.previous);
}

/** For each slice on the right, indexes of left slices it may follow. */
function edges(left:Piece[],right:Piece[],previousStation:string|null):number[][] {
  return right.map(next=>left.map((prior,index)=>
    follows(next,prior,previousStation)?index:-1).filter(index=>index>=0));
}

/** Lesson starts reachable from the start of the order, per slice. */
function forward(columns:Piece[][],required:number,order:Order):Span[][][] {
  const result:Span[][][]=[];
  for (const [position,rows] of columns.entries()) {
    const links=position===0?null:edges(columns[position-1],rows,order.stations[position-1]);
    result.push(rows.map((row,index)=>{
      const range=slot(row,required);
      if (!range) return [];
      if (position===0) return follows(row,null,null)?[range]:[];
      const prior=union(result[position-1].filter((_,before)=>links![index].includes(before)));
      // A lesson occupies [start,start+required), so follow its finish ticks.
      return meet([range],dilate(shift(prior,required),row.wait??0));
    }));
  }
  return result;
}

/** Lesson starts from which the rest of the order can still finish. */
function backward(columns:Piece[][],required:number,order:Order):Span[][][] {
  const total=columns.length;
  const result:Span[][][]=new Array(total);
  result[total-1]=columns[total-1].map(row=>{
    const range=slot(row,required);
    return range?[range]:[];
  });
  for (let position=total-2;position>=0;position--) {
    const links=edges(columns[position],columns[position+1],order.stations[position]);
    const nextWait=columns[position+1].map(row=>row.wait??0);
    result[position]=columns[position].map((row,index)=>{
      const range=slot(row,required);
      if (!range) return [];
      const allowed:Span[]=[];
      for (const [after,priorIndexes] of links.entries()) {
        if (!priorIndexes.includes(index)) continue;
        for (const span of result[position+1][after]) {
          allowed.push({lo:span.lo-required-nextWait[after],hi:span.hi-required});
        }
      }
      return meet([range],allowed);
    });
  }
  return result;
}

/** Start ticks from which positions 0..last can all be taught in this order. */
function prefixStarts(columns:Piece[][],required:number,order:Order,last:number):Span[] {
  const part={id:order.id,stations:order.stations.slice(0,last+1)};
  return union(backward(columns.slice(0,last+1),required,part)[0]??[]);
}

/** Why no lesson at `position` can be reached from a valid start. */
function reasonAt(position:number,columns:Piece[][],ahead:Span[][][],records:Located<Course>[],
  order:Order,required:number,complete:boolean):string {
  if (position===0) {
    if (!columns[0].length) return "no_two_lane_pass";
    if (!columns[0].some(row=>slot(row,required))) return "too_short";
    return complete?"no_two_lane_pass":"earlier_missing";
  }
  if (!union(ahead[position-1]??[]).length) return "earlier_missing";
  const station=order.stations[position];
  const previous=order.stations[position-1];
  const rows=records.filter(row=>row.station===station && row.previous!==null);
  if (!rows.length) return "no_companion";
  const pieces=columns[position];
  if (!pieces.length) return "wrong_predecessor";
  if (!pieces.some(row=>row.backed)) {
    return pieces.every(row=>row.why==="outside_scope")?"outside_scope":"coverage_unbacked";
  }
  if (!pieces.some(row=>slot(row,required))) return "too_short";
  const names=new Set(columns[position-1].flatMap(row=>row.labels));
  if (!rows.some(row=>row.previous===previous ||
    (row.previous!==null&&names.has(row.previous)))) return "wrong_predecessor";
  return "wait_exceeded";
}

function evaluate(rules:Rules,order:Order,views:ReadonlyMap<string,StationView>,
  records:Located<Course>[],scope:Window,cutoff:number):OrderView {
  const columns:Piece[][]=order.stations.map((station,position)=>
    column(records,views.get(station),scope,station,position===0));
  const required=rules.requiredDuration;
  const ahead=forward(columns,required,order);
  const behind=backward(columns,required,order);
  const reachable=columns.map((_,position)=>union(ahead[position]??[]));
  const completable=columns.map((_,position)=>meet(reachable[position],union(behind[position]??[])));
  const complete=columns.length>0 && completable[0].length>0;
  const firstEmpty=reachable.findIndex(rows=>!rows.length);
  const reachesThrough=firstEmpty<0?columns.length-1:firstEmpty-1;
  const blockedAt=complete?null:(firstEmpty<0?null:firstEmpty);
  const gap=(position:number):OrderGap=>{
    const reason=reasonAt(position,columns,ahead,records,order,required,complete);
    return {position,station:order.stations[position],
      previous:position?order.stations[position-1]:null,reason,
      detail:NOTES[reason]??"",cutoff};
  };
  const missing:OrderGap[]=[];
  for (const [position,rows] of reachable.entries()) if (!rows.length) missing.push(gap(position));
  const positions:PositionView[]=order.stations.map((station,position)=>{
    const full=completable[position];
    const segments:Segment[]=columns[position].map((row,index)=>{
      const range=slot(row,required);
      const usable=!!range;
      return {start:row.start,end:row.end,name:row.labels[0]??null,labels:row.labels,
        revision:row.revision,previous:row.previous,wait:row.wait,declared:row.declared,
        uncovered:row.uncovered,backed:row.backed,usable,
        reachable:usable&&meet(ahead[position][index],[range!]).length>0,
        applicable:usable&&meet(full,[range!]).length>0,
        reason:row.why??(row.backed&&!usable?"too_short":null),origin:row.origin};
    });
    return {position,station,previous:position?order.stations[position-1]:null,
      ready:segments.some(row=>row.usable),applicable:segments.some(row=>row.applicable),
      reachable:windows(reachable[position]),starts:windows(full),segments,
      reason:segments.some(row=>row.applicable)?null:
        (reachable[position].length?"successor_missing":
          (columns[position].length?gap(position).reason:
            (position===0?"no_two_lane_pass":gap(position).reason)))};
  });
  const blocked=blockedAt===null?null:gap(blockedAt);
  const start=complete?windows(completable[0]):[];
  const partial=reachesThrough<0?[]:windows(prefixStarts(columns,required,order,reachesThrough));
  return {id:order.id,stations:order.stations,complete,start,
    earliest:start.length?start[0].start:null,partialStart:partial,reachesThrough,
    blockedAt,blocked,missing,positions};
}

export function courseReport(view:{
  rules:Rules;stations:StationView[];audit:{courses:CourseDecision[]};
  asked:{cutoff:number} & Window;overall:CourseView["line"];
}):CourseView {
  const records:Located<Course>[]=view.audit.courses.map(row=>row.row);
  const views=new Map(view.stations.map(row=>[row.station,row]));
  const table:CourseRecord[]=view.audit.courses.map(({row})=>({
    name:row.name,revision:row.revision,station:row.station,previous:row.previous,wait:row.wait,
    coverage:row.cover.map(item=>({start:item.start,end:item.end})),
    receipt:row.minute,origin:row.origin,
  })).sort((a,b)=>lex(a.station,b.station)||lex(a.name,b.name)||a.revision-b.revision);
  return {
    cutoff:view.asked.cutoff,
    scope:{start:view.asked.start,end:view.asked.end},
    line:view.overall,
    stations:view.stations.map(row=>({station:row.station,intervals:row.intervals,
      missing:row.missing})),
    orders:view.rules.orders.map(order=>
      evaluate(view.rules,order,views,records,view.asked,view.asked.cutoff)),
    records:table,
  };
}

export const curriculum=courseReport;
export const plan=courseReport;
export const orders=courseReport;
export const sequence=courseReport;
