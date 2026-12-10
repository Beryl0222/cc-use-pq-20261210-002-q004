import type { Inspection } from "./inspect.js";

export function course(view:Inspection) {
  return view.course;
}

export const plan=course;
export const sequence=course;
