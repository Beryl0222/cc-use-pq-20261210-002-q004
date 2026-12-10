import assert from "node:assert/strict";
import { test } from "node:test";
import { readRules } from "../src/training/policy.js";
import { course, courseRule, parse, query, rule, run, sample, sheet } from "./example.js";
import { inspect, preview, stationStatus, trace } from "../src/reports/inspect.js";
import { issue, opened, verify } from "../src/reports/archive.js";
import { compare } from "../src/reports/change.js";
import { calendar } from "../src/reports/calendar.js";

function view(rows: string[][],cutoff=query.cutoff) {
  const extra=parse("desk",sheet("Desk","CourseA",14,rows));
  return inspect(courseRule(),[...sample(),extra],{...query,cutoff});
}

test("a companion for one order does not qualify the opposite order",()=>{
  const current=view([course("AfterHill","River","Hill",0,[[25,35]])]);
  const morning=current.course.orders.find(row=>row.id==="morning")!;
  const afternoon=current.course.orders.find(row=>row.id==="afternoon")!;
  assert.equal(morning.complete,true);
  assert.deepEqual(morning.start,[{start:15,end:16}]);
  assert.equal(afternoon.complete,false);
  assert.deepEqual(afternoon.blocked,{position:1,station:"Hill",previous:"River",
    reason:"no_companion",detail:"no live course companion exists for this station at this cutoff",
    cutoff:25});
  assert.deepEqual(afternoon.partialStart,[{start:12,end:36}]);
  assert.equal(afternoon.reachesThrough,0);

  const reverse=view([course("AfterRiver","Hill","River",10,[[12,40]])]);
  assert.equal(reverse.course.orders.find(row=>row.id==="afternoon")!.complete,true);
  assert.equal(reverse.course.orders.find(row=>row.id==="morning")!.complete,false);
});

test("the longest wait is measured from the previous lesson end",()=>{
  // Hill's lessons in the scope end at 25 or 35; River's companion starts at 30.
  assert.equal(view([course("AfterHill","River","Hill",0,[[30,40]])])
    .course.orders.find(row=>row.id==="morning")!.complete,false);
  const patient=view([course("AfterHill","River","Hill",5,[[30,40]])]);
  const morning=patient.course.orders.find(row=>row.id==="morning")!;
  assert.equal(morning.complete,true);
  assert.deepEqual(morning.start,[{start:15,end:16}]);
  assert.equal(view([course("AfterHill","River","Hill",0,[[35,45]])])
    .course.orders.find(row=>row.id==="morning")!.complete,true);
});

test("declared coverage must be backed, long enough and splittable",()=>{
  const short=view([course("AfterHill","River","Hill",0,[[25,30]])]);
  assert.equal(short.course.orders.find(row=>row.id==="morning")!.blocked?.reason,"too_short");
  const unbacked=view([course("AfterHill","River","Hill",0,[[46,49]])]);
  assert.equal(unbacked.course.orders.find(row=>row.id==="morning")!.blocked?.reason,"coverage_unbacked");
  const outside=view([course("AfterHill","River","Hill",0,[[55,60]])]);
  assert.equal(outside.course.orders.find(row=>row.id==="morning")!.blocked?.reason,"outside_scope");

  const split=view([course("AfterHill","River","Hill",0,[[25,30],[32,35]])]);
  const river=split.course.orders.find(row=>row.id==="morning")!.positions[1];
  assert.deepEqual(river.segments.map(row=>[row.start,row.end,row.usable]),[
    [25,30,false],[32,35,false],
  ]);
  assert.equal(river.applicable,false);
});

test("companions can name the exact trial backing the opening station",()=>{
  const named=view([course("AfterTrial","River","HillThree",0,[[35,45]])]);
  const order=named.course.orders.find(row=>row.id==="morning")!;
  assert.equal(order.complete,true);
  assert.deepEqual(order.start,[{start:25,end:26}]);
  const other=view([course("AfterTrial","River","HillTwo",0,[[35,45]])]);
  assert.equal(other.course.orders.find(row=>row.id==="morning")!.complete,false);
});

test("cutoffs isolate later companions while earlier conclusions stay readable",()=>{
  const early=parse("deskA",sheet("Desk","CourseA",14,
    [course("AfterHill","River","Hill",0,[[25,26]])]));
  const late=parse("deskB",sheet("Desk","CourseB",30,
    [course("AfterHill","River","Hill",0,[[25,40]],2)]));
  const inputs=[...sample(),early,late];
  const before=inspect(courseRule(),inputs,{...query,cutoff:20});
  const after=inspect(courseRule(),inputs,{...query,cutoff:31});
  assert.equal(before.course.orders.find(row=>row.id==="morning")!.blocked?.reason,"too_short");
  assert.equal(after.course.orders.find(row=>row.id==="morning")!.complete,true);

  const old=issue(before,"Early");
  const now=issue(after,"Later");
  assert.deepEqual(old.body.course.find(row=>row.id==="morning"),{
    id:"morning",stations:["Hill","River"],complete:false,start:[],earliest:null,
    reachesThrough:0,blocked:{position:1,station:"River",previous:"Hill",reason:"too_short",cutoff:20},
    missing:[{position:1,station:"River",previous:"Hill",reason:"too_short",cutoff:20}],
  });
  assert.equal(now.body.course.find(row=>row.id==="morning")!.complete,true);
  assert.equal(verify(old,inputs).verified,true);
  assert.equal(verify(now,inputs).verified,true);
  const changes=compare(old,now).course.find(row=>row.id==="morning")!;
  assert.equal(changes.qualified,true);
  assert.equal(changes.earlier?.blocked?.reason,"too_short");
  assert.equal(changes.later?.complete,true);
  assert.equal(opened(old).body.label,"Early");
  const damaged=structuredClone(now) as {body:{course:{complete:boolean}[]};checksum:string};
  const first=damaged.body.course[0];
  first.complete=!first.complete;
  assert.throws(()=>opened(damaged),/archive changed/);

  // With the same cutoff and the same originals, only the companion differs,
  // so the station desk sees identical intervals and conclusions never leak.
  const companions=[...sample(),early];
  const withoutLate=inspect(courseRule(),companions,{...query,cutoff:31});
  const withLate=inspect(courseRule(),[...companions,late],{...query,cutoff:31});
  assert.deepEqual(withLate.overall,withoutLate.overall);
  assert.deepEqual(withLate.stations.map(row=>[row.station,row.intervals,row.missing]),
    withoutLate.stations.map(row=>[row.station,row.intervals,row.missing]));
  assert.notDeepEqual(withLate.course.orders,withoutLate.course.orders);
});

test("course receipts change no station intervals or accepted observations",()=>{
  const plain=inspect(courseRule(),sample(),query);
  const withCourse=view([course("AfterHill","River","Hill",0,[[25,35]])]);
  assert.deepEqual(withCourse.overall,plain.overall);
  assert.deepEqual(withCourse.stations.map(row=>[row.station,row.intervals,row.missing]),
    plain.stations.map(row=>[row.station,row.intervals,row.missing]));
  assert.deepEqual(withCourse.audit.decisions,plain.audit.decisions);
  // The existing station preview keeps the same intervals, gaps and line.
  const stationPreview=(current:ReturnType<typeof inspect>)=>{
    const shown=preview(current);
    return {line:shown.line,reasons:shown.reasons,stations:shown.stations};
  };
  assert.deepEqual(stationPreview(withCourse),stationPreview(plain));
  // The same review material also carries the course choice to the teacher.
  assert.deepEqual(preview(withCourse).course,withCourse.course);
  assert.notDeepEqual(preview(withCourse).course,preview(plain).course);
  const visit=[{id:"Look",start:0,end:50,duration:8,stations:["Hill","River"]}];
  assert.deepEqual(calendar(withCourse,visit),calendar(plain,visit));
  assert.deepEqual(stationStatus(withCourse,"River").courses.map(row=>row.row.name),["AfterHill"]);
  assert.deepEqual(trace(withCourse,"River","AfterHill").windows.map(row=>[row.start,row.end]),
    [[25,35]]);
});

test("compact ranges and alternate kind names parse identically",()=>{
  const wide=view([course("AfterHill","River","Hill",0,[[25,35]])]);
  const compact=inspect(courseRule(),[...sample(),parse("desk",sheet("Desk","CourseA",14,
    [["FOLLOW","AfterHill","1","River","Hill","0","25-35","配套交接"]]))],query);
  assert.deepEqual(compact.course.orders.map(row=>[row.id,row.complete,row.start]),
    wide.course.orders.map(row=>[row.id,row.complete,row.start]));
  assert.deepEqual(compact.course.records.map(row=>row.coverage),
    [[{start:25,end:35}]]);

  const split=view([course("AfterHill","River","Hill",0,[[25,30],[32,35]])]);
  const pieces=split.course.orders.find(row=>row.id==="morning")!.positions[1].segments;
  assert.deepEqual(pieces.map(row=>[row.start,row.end]),[[25,30],[32,35]]);
});

test("rules accept explicit orders and reject malformed ones",()=>{
  const explicit=courseRule();
  assert.deepEqual(readRules(explicit).orders.map(row=>row.id),["morning","afternoon"]);
  const strings=structuredClone(explicit) as unknown as Record<string,unknown>;
  strings.orders=["Hill>River","River>Hill"];
  assert.deepEqual(readRules(strings).orders.map(row=>row.stations),[
    ["Hill","River"],["River","Hill"],
  ]);
  const implied=structuredClone(rule) as typeof rule & {orders?:unknown};
  assert.deepEqual(readRules(implied).orders.map(row=>[row.id,row.stations]),[
    ["morning",["Hill","River"]],["afternoon",["River","Hill"]],
  ]);
  const missing=structuredClone(explicit) as {orders:unknown};
  delete missing.orders;
  assert.deepEqual(readRules(missing).orders.map(row=>row.id),["morning","afternoon"]);
  const unknown=structuredClone(explicit) as unknown as Record<string,unknown>;
  unknown.orders=[{id:"gap",stations:["Hill","Gone"]}];
  assert.throws(()=>readRules(unknown),/unknown order station/);
  const duplicate=structuredClone(explicit) as unknown as Record<string,unknown>;
  duplicate.orders=[{id:"same",stations:["Hill","River"]},{id:"same",stations:["River","Hill"]}];
  assert.throws(()=>readRules(duplicate),/duplicate order/);
});

test("course rows respect station scope and never add trial authority",()=>{
  const forged=parse("forged",sheet("Desk","Forged",14,[run("Fake","Hill","H1",0,20)]));
  const mixed=inspect(courseRule(),[...sample(),forged],query);
  assert.equal(mixed.book.decisions.find(row=>row.ref==="trial/Hill/Fake")?.result,"unauthorised");
  const outside=parse("outside",sheet("Partner","Outside",14,
    [course("Borrowed","River","Hill",0,[[25,35]])]));
  const blocked=inspect(courseRule(),[...sample(),outside],query);
  assert.equal(blocked.book.decisions.find(row=>row.ref==="course/River/Borrowed")?.result,
    "unauthorised");
  assert.equal(blocked.course.orders.find(row=>row.id==="morning")!.complete,false);
  const desk=parse("deskCheck",sheet("Desk","DeskCheck",14,
    [["CHECK","Odd","1","Hill","HillOne","1","accept",
      "0".repeat(64)]]));
  assert.equal(inspect(courseRule(),[...sample(),desk],query).book.decisions
    .find(row=>row.ref==="review/Hill/Odd")?.result,"unauthorised");
});
