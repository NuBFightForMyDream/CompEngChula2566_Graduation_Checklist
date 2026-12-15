// รวมหลักสูตรกับแผนของผู้ใช้เป็นมุมมองเดียว
// จุดสำคัญ: ช่องวิชาเลือกที่เลือกวิชาแล้ว จะได้ prereq และ offered ของวิชาที่เลือก ตาม JSON หลักสูตร

import { isGrade, PASSING, prereqMet } from "./grades.ts";
import { buildGraph, findConflicts, type Graph, isSem, isSummer, offeredIn, SEMS, semIdx, topoSort } from "./graph.ts";
import type {
  Choice,
  Course,
  CourseStatus,
  Curriculum,
  ExtraCourse,
  Grade,
  PlanState,
  PoolOption,
  Sem,
} from "./types.ts";

/** category ของวิชาเรียนเพิ่มที่ไม่นับเข้าหมวดใดในหลักสูตร */
export const EXTRA_CATEGORY = "extra";
const EXTRA_CATEGORY_ORDER = ["gened", "21st", "approved", "elective", "free"];

/** หมวดที่วิชาเรียนเพิ่มเลือกนับเข้าได้ ใช้เฉพาะหมวดที่มีจริงใน JSON */
export const extraCategories = (cur: Curriculum) => [
  ...EXTRA_CATEGORY_ORDER.filter((k) => cur.categories[k]),
  EXTRA_CATEGORY,
];

/** วิชา GenEd ที่นักศึกษาเลือกเรียนเอง (ช่อง GenEd ที่มี pool และวิชาเรียนเพิ่มในหมวด GenEd) แสดงแยกเป็นแถวใต้ตาราง */
export const isGenEdPick = (c: Course) => c.category === "gened" && (!!c.pool || !!c.extra);

/** วิชาที่อยู่ในแถว GenEd: GenEd ที่เลือกเรียนเอง และทุกวิชาที่วางไว้ภาคฤดูร้อน ซึ่งไม่มีคอลัมน์บนตาราง */
export const inGenEdRow = (c: Course, place: Record<string, Sem>) =>
  isGenEdPick(c) || (place[c.id] !== undefined && isSummer(place[c.id] as Sem));

export const optionOf = (cur: Curriculum, slot: Course, optionId: string | null): PoolOption | undefined =>
  optionId === null || !slot.pool ? undefined : cur.pools?.[slot.pool]?.options.find((o) => o.id === optionId);

const extraToCourse = (e: ExtraCourse): Course => ({ ...e, prereq: [], extra: true });

/** วิชาจริงที่มีผลในแผนนี้ รวม prereq / offered ของวิชาที่เลือกลงช่อง และวิชาเรียนเพิ่ม */
export function effectiveCourses(cur: Curriculum, choices: Record<string, Choice>, extras: ExtraCourse[]): Course[] {
  const slots = cur.courses.map((c) => {
    const choice = choices[c.id];
    const option = choice ? optionOf(cur, c, choice.id) : undefined;
    if (!option) return c;
    return { ...c, prereq: option.prereq ?? c.prereq, offered: option.offered ?? c.offered };
  });
  return [...slots, ...extras.map(extraToCourse)];
}

/** เทอมเริ่มต้นของวิชา ถ้าเทอมในแผนไม่เปิดสอนจะหาเทอมถัดไปที่เปิด */
export function defaultSemOf(course: Course): Sem {
  if (offeredIn(course, course.semester)) return course.semester;
  const later = SEMS.find((s) => semIdx(s) > semIdx(course.semester) && offeredIn(course, s));
  return later ?? SEMS.find((s) => offeredIn(course, s)) ?? course.semester;
}

export const defaultPlace = (courses: Course[]) => Object.fromEntries(courses.map((c) => [c.id, defaultSemOf(c)]));

export const emptyPlan = (cur: Curriculum): PlanState => ({
  passed: [],
  place: defaultPlace(cur.courses),
  choices: {},
  extras: [],
  grades: {},
});

/** เก็บเฉพาะวิชาที่ prereq ครบ (ผ่านหรือได้ F) เดินตาม topological order รอบเดียว */
export function cleanPassed(
  g: Graph,
  order: string[],
  passed: Iterable<string>,
  grades: Record<string, Grade>,
): Set<string> {
  const wanted = new Set(passed);
  const ok = new Set<string>();
  for (const v of order) {
    if (wanted.has(v) && (g.prereqs.get(v) ?? []).every((p) => prereqMet(p, ok, grades))) ok.add(v);
  }
  return ok;
}

/** ทำความสะอาดแผนที่โหลดมา (จากเบราว์เซอร์ ไฟล์ หรือ Firestore) ให้ตรงกับหลักสูตรปัจจุบัน */
export function normalizePlan(cur: Curriculum, raw: Partial<PlanState> | null | undefined): PlanState {
  const extras = (raw?.extras ?? [])
    .filter((e) => e?.id && isSem(e.semester))
    .map((e) => ({ ...e, category: cur.categories[e.category] ? e.category : EXTRA_CATEGORY }));

  const choices: Record<string, Choice> = {};
  for (const [id, choice] of Object.entries(raw?.choices ?? {})) {
    const slot = cur.courses.find((c) => c.id === id);
    if (!slot?.pool || !choice) continue;
    if (choice.id === null) {
      choices[id] = choice;
      continue;
    }
    const option = optionOf(cur, slot, choice.id);
    if (option) choices[id] = { id: option.id, code: option.code, name: option.name, credits: option.credits };
  }

  const courses = effectiveCourses(cur, choices, extras);
  const g = buildGraph(courses);
  const order = topoSort(g);
  const passed = cleanPassed(g, order, raw?.passed ?? [], raw?.grades ?? {});

  const place = defaultPlace(courses);
  for (const c of courses) {
    const sem = raw?.place?.[c.id];
    if (isSem(sem) && offeredIn(c, sem)) place[c.id] = sem;
  }

  // เทอมของวิชาเรียนเพิ่มเก็บสองที่ ให้ place เป็นตัวจริงเสมอ
  const syncedExtras = extras.map((e) => ({ ...e, semester: place[e.id] as Sem }));

  const grades: Record<string, Grade> = {};
  for (const [id, grade] of Object.entries(raw?.grades ?? {})) {
    if (g.courses.has(id) && isGrade(grade) && PASSING.has(grade) === passed.has(id)) grades[id] = grade;
  }

  // ลำดับใน passed ไม่สำคัญ แต่ทำให้คงที่เพื่อเทียบ state กันได้
  return { passed: order.filter((id) => passed.has(id)), place, choices, extras: syncedExtras, grades };
}

export interface PlanModel {
  curriculum: Curriculum;
  state: PlanState;
  courses: Course[];
  graph: Graph;
  order: string[];
  passed: Set<string>;
  /** prereq ที่ยังบังคับลำดับเทอม: ไม่รวมตัวที่ได้ F เพราะลงซ้ำพร้อมหรือหลังวิชาที่ต่อจากมันได้ */
  termPrereqs: Graph["prereqs"];
  conflicts: [string, string][];
  course(id: string): Course;
  codeOf(id: string): string;
  nameOf(id: string): string;
  creditsOf(id: string): number;
  label(id: string): string;
  statusOf(id: string): CourseStatus;
  missingPrereqs(id: string): string[];
  isMoved(id: string): boolean;
}

export function createModel(curriculum: Curriculum, state: PlanState): PlanModel {
  const courses = effectiveCourses(curriculum, state.choices, state.extras);
  const graph = buildGraph(courses);
  const passed = new Set(state.passed);
  const course = (id: string) => {
    const found = graph.courses.get(id);
    if (!found) throw new Error(`ไม่พบวิชา ${id}`);
    return found;
  };
  const codeOf = (id: string) => {
    const c = course(id);
    return state.choices[id]?.code ?? c.code ?? c.id;
  };
  const nameOf = (id: string) => state.choices[id]?.name ?? course(id).name;
  const missingPrereqs = (id: string) =>
    (graph.prereqs.get(id) ?? []).filter((p) => !prereqMet(p, passed, state.grades));
  const termPrereqs = new Map(
    [...graph.prereqs].map(([id, pres]) => [id, pres.filter((p) => state.grades[p] !== "F")]),
  );
  return {
    curriculum,
    state,
    courses,
    graph,
    order: topoSort(graph),
    passed,
    termPrereqs,
    conflicts: findConflicts(termPrereqs, state.place),
    course,
    codeOf,
    nameOf,
    creditsOf: (id) => state.choices[id]?.credits ?? course(id).credits,
    label: (id) => `${codeOf(id)} ${nameOf(id)}`,
    statusOf: (id) => (passed.has(id) ? "passed" : missingPrereqs(id).length ? "locked" : "available"),
    missingPrereqs,
    isMoved: (id) => state.place[id] !== defaultSemOf(course(id)),
  };
}

/** ผู้ใช้เริ่มทำอะไรกับแผนนี้แล้วหรือยัง ใช้ตัดสินว่ามีข้อมูลในเบราว์เซอร์ที่ควรย้ายเข้าบัญชีไหม */
export function hasProgress(cur: Curriculum, state: PlanState) {
  if (state.passed.length || state.extras.length) return true;
  if (Object.keys(state.grades).length || Object.keys(state.choices).length) return true;
  const defaults = defaultPlace(cur.courses);
  return Object.entries(state.place).some(([id, sem]) => defaults[id] !== sem);
}

const sortedEntries = <T>(record: Record<string, T>) =>
  Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** เทียบเนื้อหาสองแผน โดยไม่สนลำดับของ key ซึ่งไม่มีความหมาย */
export function samePlan(a: PlanState, b: PlanState) {
  const canonical = (s: PlanState) =>
    JSON.stringify([
      [...s.passed].sort(),
      sortedEntries(s.place),
      sortedEntries(s.grades),
      sortedEntries(s.choices).map(([k, c]) => [k, c.id, c.code, c.name, c.credits]),
      s.extras.map((e) => [e.id, e.code, e.name, e.credits, e.category, e.semester]),
    ]);
  return canonical(a) === canonical(b);
}
