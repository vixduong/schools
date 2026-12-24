import type { Lesson, LessonPublication, LibraryItem } from "@/api/lessons";
import { viDate } from "@/lib/attendance";
import { blankDocument, type ContentDocument, isKnown, toDocument } from "@/lib/content";
import { documentRefused } from "@/lib/content-failures";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";
import { schoolClock } from "@/lib/timetable";

/** A lesson as it is being written. */
export type TypedLesson = {
  subject: string;
  grade: string;
  title: string;
  chapter: string;
  content: ContentDocument;
};

export const blankLesson = (): TypedLesson => ({
  subject: "",
  grade: "",
  title: "",
  chapter: "",
  content: blankDocument(),
});

export const typedLesson = (lesson: Lesson): TypedLesson => ({
  subject: String(lesson.subject),
  grade: String(lesson.grade_number),
  title: lesson.title,
  chapter: lesson.chapter,
  // What a newer page wrote is left as it is.
  content: isKnown(lesson.content, "lesson") ? toDocument(lesson.content) : lesson.content,
});

/** "Toán · khối 7 · Số hữu tỉ". */
export const aboutLesson = (
  lesson: Pick<Lesson, "subject_name" | "grade_number" | "chapter">,
): string =>
  [lesson.subject_name, `khối ${lesson.grade_number}`, lesson.chapter].filter(Boolean).join(" · ");

/** The same of a shared one: "… · Cô Hoa · chia sẻ 21/02". */
export const aboutShared = (lesson: LibraryItem): string => {
  const { day } = schoolClock(new Date(lesson.shared_at));
  return `${aboutLesson(lesson)} · ${lesson.author_name} · chia sẻ ${sayDay(day)}`;
};

/** Whether the member wrote it: only its author is told how often it was copied. */
export const isMine = (lesson: Lesson) => lesson.copies !== null;

/** The School's day. */
export const schoolToday = () => schoolClock(new Date()).day;

/** "02/03", with the year when it is another. */
export const sayDay = (day: string) => viDate(day, day.slice(0, 4) !== schoolToday().slice(0, 4));

/** Whether the class sees the lesson today. */
export const isRead = (given?: LessonPublication) =>
  !!given && !given.withdrawn_at && given.visible_from <= schoolToday();

/** What a class has of the lesson. */
export function publicationText(given?: LessonPublication): string {
  if (!given) return "chưa giao";
  if (given.withdrawn_at)
    return `không thấy bài, đã thu hồi ngày ${sayDay(schoolClock(new Date(given.withdrawn_at)).day)}`;
  const version = `bản ${given.version}`;
  const from = `từ ${sayDay(given.visible_from)}`;
  return isRead(given) ? `${version}, ${from}` : `chưa thấy bài; ${version} ${from}`;
}

/** "7A và 7B". */
export const listed = (names: string[]) => new Intl.ListFormat("vi").format(names);

const NO_RIGHT = "Bạn không còn quyền làm việc này với bài giảng. Tải lại trang để xem.";
export const CHANGED = "Bài giảng này vừa được lưu ở nơi khác.";
const NOT_SAVED = "Chưa lưu được bài giảng. Kiểm tra lại rồi lưu lại.";
const NOT_COPIED = "Chưa chép được bài giảng. Kiểm tra lại rồi chép lại.";
const NOT_SHARED = "Chưa làm được. Đóng hộp này rồi thử lại.";
const NOT_GIVEN = "Chưa làm được. Đóng hộp này, xem lại các lớp rồi thử lại.";
const FIELD: Record<string, string> = {
  subject: "Chọn môn.",
  grade_number: "Chọn khối.",
  title: "Nhập tên bài, tối đa 200 ký tự.",
  chapter: "Tên chương tối đa 200 ký tự.",
};

const notABadRequest = (status: number, body: unknown, generic: string) =>
  // The role refusal is DRF's own 403; any other (a failed CSRF check) is not about the role.
  status === 403 && (body as { detail?: string } | undefined)?.detail === DRF_DENIED
    ? new FormFailure(NO_RIGHT, {})
    : refusal(status, body, generic);

/** The refusal of a save, under the ids of the form's fields. */
export function lessonFailure(status: number, body: unknown): Error {
  if (status !== 400) return notABadRequest(status, body, NOT_SAVED);
  const error = (body ?? {}) as Record<string, string[] | undefined>;
  const fields: Record<string, string> = {};
  for (const [name, words] of Object.entries(FIELD)) if (error[name]) fields[name] = words;
  if (error.content)
    fields.content = error.content.includes("too_many_images")
      ? "Bài giảng chỉ có tối đa 50 hình."
      : documentRefused(error.content);
  if (error.expected) return new FormFailure(CHANGED, fields);
  if (error.constraint?.includes("lesson_subject_is_active"))
    fields.subject = "Môn này đã ngừng dùng nên không soạn thêm bài được.";
  return new FormFailure(Object.keys(fields).length ? undefined : NOT_SAVED, fields);
}

/** The refusal of sharing a lesson with the group, or of ending it. */
export const sharingFailure = (status: number, body: unknown): Error =>
  status === 400 ? new FormFailure(NOT_SHARED, {}) : notABadRequest(status, body, NOT_SHARED);

/** The refusal of a copy: nothing was made. Any other error leaves that open. */
export function copyFailure(status: number, body: unknown): Error {
  const error = (status === 400 && body ? body : {}) as Record<string, string[] | undefined>;
  if (status === 404 || error.constraint?.includes("lesson_copied_from_shared"))
    return new FormFailure("Chưa chép được: tác giả không còn chia sẻ bài này.", {});
  if (status !== 400) return notABadRequest(status, body, NOT_COPIED);
  const fields: Record<string, string> = {};
  if (error.subject || error.constraint?.includes("lesson_subject_is_active"))
    fields.subject = "Không chép vào môn này được. Chọn môn khác.";
  if (error.grade_number) fields.grade_number = "Chọn khối.";
  return new FormFailure(Object.keys(fields).length ? undefined : NOT_COPIED, fields);
}

/** The refusal of a publication or a withdrawal, which is of all its `classes` (their names) or of
 * none; the server does not say which class it was about. */
export function publicationFailure(
  status: number,
  body: unknown,
  lesson: Pick<Lesson, "subject_name" | "grade_number">,
  classes: string[],
): Error {
  if (status !== 400) return notABadRequest(status, body, NOT_GIVEN);
  const { constraint: [rule] = [], classes: codes } = (body ?? {}) as Record<
    string,
    string[] | undefined
  >;
  const said = (one: string, several: string) =>
    new FormFailure(
      classes.length === 1
        ? `Chưa giao được: ${one}.`
        : `Chưa giao cho lớp nào: trong các lớp đã chọn ${several}. Bỏ lớp đó rồi giao lại.`,
      {},
    );
  const outside = `không thuộc khối ${lesson.grade_number} hoặc không thuộc năm học này`;
  if (rule === "lessonpublication_fits")
    return said(`lớp ${classes[0]} ${outside}`, `có lớp ${outside}`);
  if (rule === "lessonpublication_taught")
    return said(
      `hôm nay bạn không dạy ${lesson.subject_name} ở lớp ${classes[0]}`,
      `có lớp hôm nay bạn không dạy ${lesson.subject_name}`,
    );
  if (codes?.includes("not_published"))
    return new FormFailure(
      "Chưa thu hồi lớp nào: có lớp đã được thu hồi ở nơi khác. Chọn lại rồi thu hồi.",
      {},
    );
  return new FormFailure(NOT_GIVEN, {});
}
