import type { ChosenQuestion, OnlineTestDetail, TestKind, TestStatus } from "@/api/online-tests";
import type { Question, QuestionItem } from "@/api/questions";
import { blankDocument, type ContentDocument, isKnown, toDocument } from "@/lib/content";
import { documentRefused } from "@/lib/content-failures";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";

export const TEST_KINDS: Record<TestKind, string> = {
  regular: "Thường xuyên",
  mid_term: "Giữa kỳ",
  end_term: "Cuối kỳ",
};
export const STATUSES: Record<TestStatus, string> = {
  draft: "Đang soạn",
  submitted: "Chờ duyệt",
  approved: "Đã duyệt",
  published: "Đã phát hành",
  withdrawn: "Đã rút",
};

// The School's time, whatever the browser's: Vietnam keeps +07:00 all year.
const ZONE = "Asia/Ho_Chi_Minh";
/** An instant as a `datetime-local` field shows it. */
export const schoolTime = (iso: string) =>
  new Date(iso).toLocaleString("sv-SE", { timeZone: ZONE }).slice(0, 16).replace(" ", "T");
export const fromSchoolTime = (value: string) => `${value}:00+07:00`;
/** A time field's text as sent: the instant received, while the field shows that one. */
export const sentTime = (text: string, received?: string) =>
  received && schoolTime(received) === text ? received : text && fromSchoolTime(text);
export const sayTime = (iso: string) =>
  new Date(iso).toLocaleString("vi-VN", { timeZone: ZONE, dateStyle: "short", timeStyle: "short" });
/** "10:32:05" */
export const schoolClockTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("vi-VN", { timeZone: ZONE });

/** "1.00" as it is typed here: "1", "0,25". */
export const pointsText = (points: string) => String(Number(points)).replace(".", ",");
export const sentPoints = (text: string) => text.trim().replace(",", ".");
/** Added in hundredths: tenths do not add up as floats. */
export const totalPoints = (items: { points: string }[]) =>
  (
    items.reduce((sum, i) => sum + (Math.round(Number(sentPoints(i.points)) * 100) || 0), 0) / 100
  ).toLocaleString("vi-VN");

/** The fields of a test's own page: a new test has no instructions yet. */
export type TypedFields = TypedTest & { instructions: ContentDocument };

/** A test's fields as they are typed. */
export type TypedTest = {
  title: string;
  term: string;
  kind: TestKind;
  minutes: string;
  attempts: string;
  shuffle_questions: boolean;
  shuffle_options: boolean;
};

export const blankTest: TypedTest = {
  title: "",
  term: "",
  kind: "regular",
  minutes: "45",
  attempts: "1",
  shuffle_questions: false,
  shuffle_options: false,
};

export const typedTest = (test: OnlineTestDetail): TypedTest => ({
  title: test.title,
  term: String(test.term),
  kind: test.kind,
  minutes: String(test.minutes),
  attempts: String(test.attempts),
  shuffle_questions: test.shuffle_questions,
  shuffle_options: test.shuffle_options,
});

export const testBody = (typed: TypedTest) => ({
  title: typed.title.trim(),
  term: Number(typed.term),
  kind: typed.kind,
  minutes: Number(typed.minutes),
  attempts: typed.kind === "regular" ? Number(typed.attempts) : 1, // a periodic test is sat once
  shuffle_questions: typed.shuffle_questions,
  shuffle_options: typed.shuffle_options,
});

/** The instructions as the editor holds them; what a newer page wrote is left as it is. */
export function typedInstructions({ instructions }: OnlineTestDetail): ContentDocument {
  if (!instructions) return blankDocument();
  return isKnown(instructions) ? toDocument(instructions) : instructions;
}

/** A question of a test as it is edited; `points` as typed. */
export type TypedItem = Omit<ChosenQuestion, "newest_version">;

export const typedItems = (test: OnlineTestDetail): TypedItem[] =>
  // `newest_version` is the server's news, read from the test: it is no part of what is typed.
  test.items.map((item) => ({
    ...item,
    newest_version: undefined, // left out of the draft's text
    points: pointsText(item.points),
  }));

/** A question of the bank as one of a test. The bank's list gives no answer. */
export const chosenItem = (question: QuestionItem & Partial<Question>): TypedItem => ({
  question_version: question.version,
  question: question.id,
  number: question.number,
  points: "1",
  kind: question.kind,
  chapter: question.chapter,
  difficulty: question.difficulty,
  content: question.content,
  options: question.options,
  answer: question.answer ?? null,
  solution: question.solution ?? null,
});

/** A class of a test as it is edited: the times as their fields show them, "" while not given.
 * A year half typed is no instant yet, so nothing is converted before it is sent. */
export type TypedClass = {
  school_class: number;
  name: string;
  opens_at: string;
  closes_at: string;
};

export const typedClasses = (test: OnlineTestDetail): TypedClass[] =>
  test.classes.map((c) => ({
    school_class: c.school_class,
    name: c.school_class_name,
    opens_at: schoolTime(c.opens_at),
    closes_at: schoolTime(c.closes_at),
  }));

const NOT_DONE = "Chưa làm được. Đọc lại bài rồi thử lại.";
const FIELD: Record<string, string> = {
  title: "Nhập tên bài, tối đa 150 ký tự.",
  subject: "Chọn môn.",
  grade_number: "Chọn khối.",
  term: "Chọn học kỳ.",
  minutes: "Thời gian làm bài từ 1 đến 180 phút.",
  attempts: "Số lần làm từ 1 đến 5.",
};
/** The rules the database and the views answer by name (`OnlineTestRefusedSerializer`). */
const RULE: Record<string, string> = {
  wrong_state: "Bài đã sang bước khác, không làm được việc này nữa.",
  changed_meanwhile: "Bài này vừa được lưu ở nơi khác.",
  question_not_found: "Có câu hỏi bạn không còn xem được. Bỏ câu đó rồi lưu lại.",
  duplicate: "Mỗi lớp chỉ thêm một lần.",
  not_open: "Lớp này chưa mở hoặc đã đóng rồi.",
  onlinetest_frozen:
    "Ở bước này không sửa được phần đó. Bài đã phát hành chỉ dời được giờ đóng muộn hơn.",
  onlinetest_has_attempts: "Đã có học sinh làm bài nên không rút được.",
  onlinetest_periodic_once: "Bài giữa kỳ, cuối kỳ chỉ làm một lần.",
  onlinetest_without_items: "Bài chưa có câu hỏi nào.",
  onlinetest_without_classes: "Bài chưa có lớp nào.",
  onlinetest_window_over: "Có lớp đã hết giờ làm. Lùi giờ đóng rồi thử lại.",
  onlinetest_own_approval: "Bạn không được duyệt bài do mình soạn.",
  onlinetest_subject_is_active: "Môn này đã ngừng dùng nên không soạn thêm bài được.",
  onlinetestitem_fits: "Có câu hỏi không thuộc môn của bài.",
  onlinetestitem_question_once: "Mỗi câu hỏi chỉ đưa vào bài một lần.",
  onlinetestclass_fits: "Có lớp không thuộc khối hoặc năm học của bài.",
  onlinetestclass_taught: "Người soạn không dạy môn này ở một trong các lớp.",
  onlinetestclass_outside_term: "Giờ làm bài phải nằm trong học kỳ của bài.",
  onlinetestclass_too_short: "Từ giờ mở đến giờ đóng phải đủ thời gian làm bài.",
  onlinetestclass_closes_after_opens: "Giờ đóng phải sau giờ mở.",
  onlinetestclass_once: "Mỗi lớp chỉ thêm một lần.",
};

const START: Record<string, string> = {
  attempt_in_window: "Bài chưa mở hoặc đã đóng.",
  attempt_limit: "Bạn đã làm hết số lần được làm.",
  attempt_student_in_class: "Bài này không giao cho lớp bạn đang học.",
  attempt_test_published: "Giáo viên đã rút bài này.",
};
/** The refusal of a student's start (`TakeRefusedSerializer`). */
export function startFailure(status: number, body: unknown): Error {
  const [rule] = (body as { constraint?: string[] } | undefined)?.constraint ?? [];
  if (status === 400 && rule && START[rule]) return new FormFailure(START[rule], {});
  if (status === 403 || status === 404)
    return new FormFailure("Bạn không làm được bài này nữa. Tải lại trang để xem.", {});
  return refusal(status, body, "Chưa bắt đầu được. Tải lại trang rồi thử lại.");
}

/** The refusal of a write to a test: the fields' under `test-<name>`, an item's points under
 * `points-<place>`, everything else in words for the form. */
export function testFailure(status: number, body: unknown): Error {
  if (status === 403 && (body as { detail?: string } | undefined)?.detail === DRF_DENIED)
    return new FormFailure("Bạn không còn quyền làm việc này. Tải lại trang để xem.", {});
  if (status !== 400) return refusal(status, body, NOT_DONE);
  const error = (body ?? {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  for (const [name, words] of Object.entries(FIELD))
    if (error[name]) fields[`test-${name}`] = words;
  const codes = Object.values(error).flatMap((value) => (Array.isArray(value) ? value : []));
  let form = codes.map((code) => RULE[String(code)]).find(Boolean);
  if (error.instructions) fields["test-instructions"] = documentRefused(error.instructions);
  if (error.classes) form ??= "Nhập đủ giờ mở và giờ đóng của mỗi lớp.";
  // By place: a row with nothing wrong is an empty object.
  for (const [place, wrong] of Object.entries((error.items ?? {}) as object))
    if (wrong?.points) fields[`points-${place}`] = "Điểm từ 0,05 đến 100, tối đa 2 số lẻ.";
  return new FormFailure(form ?? (Object.keys(fields).length ? undefined : NOT_DONE), fields);
}
