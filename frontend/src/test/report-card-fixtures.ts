import { ME } from "./render-app";

const capability = (action: string, access: string) => ({
  action,
  scopes: [{ kind: "school", access }],
});
/** `ME` with these actions; "action:read" is one they may only read. */
export const member = (...actions: string[]) => ({
  ...ME,
  capabilities: actions.map((given) => {
    const [action = "", access = "write"] = given.split(":");
    return capability(action, access);
  }),
});

type Over = Record<string, unknown>;

export const AVERAGE = (value: string | null, over: Over = {}) => ({
  value,
  result: null,
  carried: false,
  ...over,
});
const LEARNING = (level: string, over: Over = {}) => ({
  state: "final",
  reason: null,
  level,
  lifted: false,
  ...over,
});
export const SUBJECT_RESULT = (subject: number, subject_name: string, over: Over = {}) => ({
  subject,
  subject_name,
  assessment: "scored",
  teachers: ["Cô Lan"],
  semester_1: AVERAGE("7.5"),
  semester_2: AVERAGE("8.0"),
  year: AVERAGE("7.8"),
  ...over,
});
export const YEAR_RESULT = (over: Over = {}) => ({
  learning: LEARNING("fair"),
  conduct: { level: "good", state: "final", reason: null, excepted: false },
  absent_sessions: 4,
  promotion: { result: "promoted", reasons: [] },
  award: "good",
  ...over,
});

export const SNAPSHOT = (full_name: string, over: Over = {}) => ({
  school_name: "THCS Mẫu",
  school_year: "2026-2027",
  class_name: "7A",
  homeroom_teachers: ["Thầy Nam", "Cô Mai"],
  student: {
    full_name,
    date_of_birth: "2014-03-09",
    gender: "female",
    ministry_student_id: "0123456789",
    national_id: null,
  },
  subjects: [
    SUBJECT_RESULT(1, "Toán", { semester_1: AVERAGE("6.5", { carried: true }) }),
    SUBJECT_RESULT(2, "Thể dục", {
      assessment: "comment_only",
      teachers: [],
      semester_1: null,
      semester_2: AVERAGE(null, { result: "pass" }),
      year: AVERAGE(null, { result: "fail" }),
    }),
  ],
  semester_1: {
    learning: null,
    conduct: { level: "pass", comment: "Cần cố gắng", carried: true },
  },
  semester_2: {
    learning: LEARNING("fair", { lifted: true }),
    conduct: { level: "good", comment: "Tiến bộ rõ", carried: false },
  },
  year: YEAR_RESULT(),
  // As migration 0004 seeds it: the database keeps it in English.
  profile_version: { id: 3, source: "Circular 22/2021/TT-BGDĐT (20 Jul 2021)" },
  ...over,
});

const TRAIT = (code: string, group: string, name: string, level: string) => ({
  code,
  group,
  name,
  level,
});
export const PRIMARY_SUBJECT = (subject: number, subject_name: string, over: Over = {}) => ({
  subject,
  subject_name,
  teachers: ["Cô Lan"],
  level: "well_done",
  test: 9 as number | null,
  comment: "Tính nhanh",
  carried: false,
  ...over,
});
/** A Primary class's card: `form`, the end of the year only. */
export const PRIMARY_SNAPSHOT = (full_name: string, over: Over = {}) => {
  const { semester_1: _first, semester_2: _second, ...shared } = SNAPSHOT(full_name);
  return {
    ...shared,
    form: "primary",
    class_name: "4A",
    subjects: [
      PRIMARY_SUBJECT(1, "Toán"),
      PRIMARY_SUBJECT(2, "Đạo đức", {
        teachers: [],
        level: "done",
        test: null,
        comment: "",
        carried: true,
      }),
    ],
    traits: [
      TRAIT("patriotism", "quality", "Yêu nước", "good"),
      TRAIT("autonomy", "general_competency", "Tự chủ và tự học", "met"),
      TRAIT("language", "specific_competency", "Ngôn ngữ", "needs_effort"),
    ],
    qualities_comment: "Lễ phép",
    competencies_comment: "",
    year: { rating: "well_done", completion: "promoted", award: "outstanding", absent_sessions: 0 },
    profile_version: {
      id: 4,
      source: "Circular 27/2020/TT-BGDĐT, amended by 89/2026",
    },
    ...over,
  };
};

const NUMBER = (id: number) => `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;

export const CARD = (id: number, student_name: string, over: Over = {}) => ({
  id,
  number: NUMBER(id),
  student: 100 + id,
  student_name,
  status: "signing_subjects",
  made_at: "2027-05-31T03:00:00Z",
  replaces: null,
  subjects: [
    { subject: 1, subject_name: "Toán", signed: true },
    { subject: 2, subject_name: "Thể dục", signed: false },
  ],
  ...over,
});

export const DETAIL = (card: ReturnType<typeof CARD>, over: Over = {}) => ({
  ...card,
  school_class: 5,
  snapshot: SNAPSHOT(card.student_name),
  signatures: [],
  ...over,
});
