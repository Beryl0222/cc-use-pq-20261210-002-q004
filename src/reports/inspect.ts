import type { Document,Evidence } from "../wire/bundles.js";
import { affected } from "../training/coverage.js";
import { checkExplanation } from "../training/approval.js";
import { inspect as analyse,type Analysis } from "../training/inspection.js";
import { id,int,lex,obj,only } from "../training/fields.js";

export interface Request { start:number; end:number; cutoff:number }

export function request(input:unknown):Request {
  const source=obj(input,"report request");
  only(source,["start","end","cutoff"],"report request");
  return {start:int(source.start,"start",0,999999),
    end:int(source.end,"end",int(source.start,"start",0,999999)+1,1_000_000),
    cutoff:int(source.cutoff,"receipt cutoff")};
}

export function inspect(input:unknown,documents:Document[],query:unknown) {
  return analyse(input,documents,request(query));
}

export type Inspection=Analysis;

export function preview(view:Inspection) {
  return {
    request:view.asked,
    line:view.overall,
    course:view.course,
    reasons:affected(view.stations,view.asked),
    stations:view.stations.map(({pairs,...station})=>({
      ...station,
      pairs:pairs.map(({proofs,...pair})=>pair),
    })),
    sources:view.book.sources,
    loose:view.book.loose,
  };
}

export function stationStatus(view:Inspection,place:unknown) {
  const station=id(place,"station");
  const intervals=view.stations.find(row=>row.station===station);
  if (!intervals) throw new Error("unknown station "+station);
  return {
    ...intervals,
    trials:view.audit.decisions.filter(row=>row.row.station===station),
    courses:view.audit.courses.filter(row=>row.row.station===station),
    detached:view.audit.detached.filter(row=>row.row.station===station),
  };
}

export function trace(view:Inspection,place:unknown,trial:unknown) {
  const station=view.rules.stations.find(row=>row.id===id(place,"station"));
  if (!station) throw new Error("unknown station");
  const label=id(trial,"trial");
  const decision=checkExplanation(view.audit.decisions,station,label);
  const history=view.book.decisions.filter(row=>row.ref==="trial/"+station.id+"/"+label);
  if (!history.length) {
    const courseHistory=view.book.decisions.filter(row=>row.ref==="course/"+station.id+"/"+label);
    if (courseHistory.length) {
      return {kind:"course" as const,station:station.id,name:label,
        records:view.audit.courses.filter(row=>row.row.name===label)
          .filter(row=>row.row.station===station.id),
        history:courseHistory,
        windows:view.course.orders.flatMap(order=>order.positions
          .filter(item=>item.station===station.id && item.previous!==null)
          .flatMap(item=>item.segments.filter(segment=>segment.name===label)
            .map(({origin,...rest})=>rest)))};
    }
  }
  const windows=view.stations.find(row=>row.station===station.id)!.pairs
    .filter(row=>row.trials.includes(label)).map(({proofs,...data})=>data);
  return {kind:"trial" as const,decision,history,windows};
}

export function origins(view:Inspection) {
  const best=view.overall.best;
  if (!best) return [];
  const found=new Map<string,Evidence>();
  for (const station of view.stations) for (const pair of station.pairs) {
    if (pair.end<=best.start || pair.start>=best.end) continue;
    for (const member of pair.proofs) for (const record of member.evidence) {
      found.set(record.file+"/"+record.from,record);
    }
  }
  return [...found.values()].sort((a,b)=>lex(a.file,b.file)||a.from-b.from);
}
