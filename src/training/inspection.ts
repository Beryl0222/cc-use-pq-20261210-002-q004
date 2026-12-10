import type { Document } from "../wire/bundles.js";
import { approve } from "./approval.js";
import { replay,type Book } from "./book.js";
import { stationCoverage,lineCoverage,type StationView } from "./coverage.js";
import { courseReport,type CourseView } from "./course.js";
import { int } from "./fields.js";
import { readRules,type Rules,type Window } from "./policy.js";

export interface Asked extends Window { cutoff:number }

export function ask(input:unknown):Asked {
  const source=(input??{}) as Record<string,unknown>;
  const start=int(source.start,"start",0,999999);
  const end=int(source.end,"end",start+1,1_000_000);
  return {start,end,cutoff:int(source.cutoff,"receipt cutoff")};
}

export interface Analysis {
  rules:Rules;
  asked:Asked;
  book:Book;
  audit:ReturnType<typeof approve>;
  stations:StationView[];
  overall:ReturnType<typeof lineCoverage>;
  course:CourseView;
}

export function inspect(input:unknown,documents:Document[],query:unknown):Analysis {
  const rules=readRules(input);
  const asked=ask(query);
  const book=replay(rules,documents,asked.cutoff);
  const audit=approve(rules,book);
  const stations=rules.stations.map(station=>stationCoverage(rules,station,audit.decisions,asked));
  const core={rules,asked,book,audit,stations,overall:lineCoverage(rules,stations,asked)};
  return {...core,course:courseReport(core)};
}
