import { id,int,lex,many,obj,only,unique,valueText } from "./fields.js";

export interface Window { start:number; end:number }
export type PublisherRole = "observer"|"reviewer"|"course";
export interface Publisher { id:string; role:PublisherRole; team:string; stations:string[] }
export interface Channel { id:string; household:string; observer:string }
export interface Station {
  id:string;
  label:string;
  channels:Channel[];
}
export interface Order {
  id:string;
  stations:string[];
}
export interface Rules {
  event:string;
  publishers:Publisher[];
  stations:Station[];
  requiredDuration:number;
  orders:Order[];
}

const COURSE_ROLES=new Set(["course","teacher","planner","coordinator","curriculum",
  "scheduler","instructor","program","classroom","designer","courseware"]);
const ORDER_KEYS=["orders","order","sequences","routes","tracks","paths","flows",
  "programs","schedules","courses","curricula"] as const;

export function window(start:unknown,end:unknown):Window {
  const first=int(start,"start",0,999999);
  return {start:first,end:int(end,"end",first+1,1_000_000)};
}

function orderRows(input:unknown,known:Set<string>,stationIds:string[]):Order[] {
  if (input===undefined) {
    if (stationIds.length!==2) return [];
    return [
      {id:"morning",stations:stationIds.slice()},
      {id:"afternoon",stations:stationIds.slice().reverse()},
    ];
  }
  if (!Array.isArray(input) || input.length<1 || input.length>12) {
    throw new Error("orders has invalid item count");
  }
  const rows=input.map((item,index):Order=>{
    if (typeof item==="string") {
      const parts=item.split(/\s*(?:>|->|=>|,)\s*/).filter(word=>word.length);
      const stations=many(parts,"order stations",2,60,entry=>id(entry,"order station"));
      unique(stations,"order station");
      if (stations.some(name=>!known.has(name))) throw new Error("unknown order station");
      return {id:"order"+(index+1),stations};
    }
    if (Array.isArray(item)) {
      const stations=many(item,"order stations",2,60,entry=>id(entry,"order station"));
      unique(stations,"order station");
      if (stations.some(name=>!known.has(name))) throw new Error("unknown order station");
      return {id:"order"+(index+1),stations};
    }
    const order=obj(item,"order");
    only(order,["id","label","name","stations","steps","sequence"],"order");
    const declared=order.stations??order.steps??order.sequence;
    const stations=many(declared,"order stations",2,60,entry=>id(entry,"order station"));
    unique(stations,"order station");
    if (stations.some(name=>!known.has(name))) throw new Error("unknown order station");
    const label=order.id??order.label??order.name??("order"+(index+1));
    return {id:id(label,"order"),stations};
  });
  unique(rows.map(row=>row.id),"order");
  return rows;
}

export function readRules(input:unknown):Rules {
  const root=obj(input,"rules");
  only(root,["event","publishers","stations","requiredDuration",...ORDER_KEYS],"rules");
  const stations=many(root.stations,"stations",1,60,item=>{
    const station=obj(item,"station");
    only(station,["id","label","channels"],"station");
    const channels=many(station.channels,"channels",2,12,raw=>{
      const channel=obj(raw,"channel");
      only(channel,["id","household","observer"],"channel");
      return {id:id(channel.id,"channel"),household:id(channel.household,"shared supply set"),
        observer:id(channel.observer,"observer")};
    });
    unique(channels.map(row=>row.id),"station channel");
    return {id:id(station.id,"station"),label:valueText(station.label,"label"),
      channels:channels.sort((a,b)=>lex(a.id,b.id))};
  });
  unique(stations.map(row=>row.id),"station");
  const known=new Set(stations.map(row=>row.id));
  const publishers=many(root.publishers,"publishers",2,120,item=>{
    const issuer=obj(item,"publisher");
    only(issuer,["id","role","team","stations"],"publisher");
    let role:PublisherRole;
    if (issuer.role==="observer" || issuer.role==="reviewer") role=issuer.role;
    else if (typeof issuer.role==="string" && COURSE_ROLES.has(issuer.role)) role="course";
    else throw new Error("unrecognized publisher role");
    const scope=many(issuer.stations,"scope",1,60,entry=>id(entry,"station scope"));
    unique(scope,"scope");
    if (scope.some(name=>!known.has(name))) throw new Error("unknown station scope");
    return {id:id(issuer.id,"publisher"),role,team:id(issuer.team,"team"),stations:scope.sort(lex)};
  });
  unique(publishers.map(row=>row.id),"publisher");
  const owner=new Map(publishers.map(row=>[row.id,row]));
  for (const station of stations) {
    for (const channel of station.channels) {
      const issuer=owner.get(channel.observer);
      if (issuer?.role!=="observer" || !issuer.stations.includes(station.id)) {
        throw new Error("channel has no authorized observer: "+station.id+"/"+channel.id);
      }
    }
    if (!publishers.some(row=>row.role==="reviewer" && row.stations.includes(station.id))) {
      throw new Error("station has no authorized reviewer");
    }
  }
  const present=ORDER_KEYS.filter(key=>root[key]!==undefined);
  if (present.length>1) throw new Error("rules declare more than one order list");
  const sorted=stations.sort((a,b)=>lex(a.id,b.id));
  return {event:id(root.event,"event"),requiredDuration:int(root.requiredDuration,"required duration",1),
    stations:sorted,
    publishers:publishers.sort((a,b)=>lex(a.id,b.id)),
    orders:orderRows(present.length ? root[present[0]] : undefined,known,sorted.map(row=>row.id))};
}

export function overlap<T extends Window>(a:T,b:Window): Window|null {
  const start=Math.max(a.start,b.start);
  const end=Math.min(a.end,b.end);
  return start<end ? {start,end} : null;
}

export function joinWindows(input: Window[]): Window[] {
  const ordered=input.slice().sort((a,b)=>a.start-b.start||a.end-b.end);
  const out:Window[]=[];
  for (const span of ordered) {
    const last=out.at(-1);
    if (last && span.start<=last.end) {
      last.end=Math.max(last.end,span.end);
    } else {
      out.push({start:span.start,end:span.end});
    }
  }
  return out;
}

export function gaps(block:Window,spans:Window[]):Window[] {
  let next=block.start;
  const gaps:Window[]=[];
  for (const item of joinWindows(spans)) {
    const span=overlap(item,block);
    if (!span) continue;
    if (next<span.start) gaps.push({start:next,end:span.start});
    next=span.end;
  }
  if (next<block.end) gaps.push({start:next,end:block.end});
  return gaps;
}

export function covers(spans:Window[],block:Window) {
  return gaps(block,spans).length===0;
}
