import type { Export, ExportFormat, ExportKind } from "@/api/exports";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";

const FORMATS: Record<ExportFormat, string> = { pdf: "PDF", docx: "Word" };

/** What a file is, as its button and its state name it: "PDF" of a lesson, "đề kèm đáp án (PDF)". */
export function fileName(kind: ExportKind, format: ExportFormat): string {
  if (kind === "lesson") return FORMATS[format];
  return `${kind === "test" ? "đề" : "đề kèm đáp án"} (${FORMATS[format]})`;
}

export const NO_WORD = "Hệ thống chưa tạo được tệp Word. Tải PDF để thay thế.";
/** An answer that did not come: the server gives the build under way to who asks again. */
export const LOST =
  "Chưa rõ máy chủ đã nhận yêu cầu chưa. Kiểm tra mạng rồi bấm lại: nếu tệp đang được tạo thì dùng tiếp tệp đó.";
export const FILE_GONE =
  "tệp không còn, vì đã quá bảy ngày hoặc bạn không còn quyền xem bài. Bấm tải để tạo tệp mới.";
const KEY_CORRECTED =
  "đáp án vừa được sửa nên tệp này không còn đúng. Bấm tải để tạo tệp mới có đáp án đã sửa.";
const NOT_READ = "Bài này không còn, hoặc bạn không còn quyền xem. Tải lại trang để xem.";

/** This server makes no Word files. */
export class NoWord extends FormFailure {}

/** What was to be exported is not there for the member. */
export const notRead = () => new FormFailure(NOT_READ, {});

const codeOf = (body: unknown) => (body as { status?: string[] } | undefined)?.status?.[0];

/** The refusal of an export that was asked for: nothing is built. Any other error leaves that
 * open. */
export function askFailure(status: number, body: unknown): Error {
  const denied = (body as { detail?: string } | undefined)?.detail === DRF_DENIED;
  if (status === 404 || (status === 403 && denied)) return notRead();
  const code = status === 409 ? codeOf(body) : undefined;
  if (code === "no_word_export") return new NoWord(NO_WORD, {});
  if (code === "too_many_exports")
    return new FormFailure("Bạn đang có ba tệp chưa tạo xong. Đợi một tệp xong rồi bấm lại.", {});
  return refusal(status, body, "Chưa tạo được tệp. Tải lại trang rồi thử lại.");
}

/** Why a finished file is not given any more, or undefined when that is not known. */
export function fileRefused(status: number, body: unknown): string | undefined {
  if (status === 404) return FILE_GONE;
  return status === 409 && codeOf(body) === "key_corrected" ? KEY_CORRECTED : undefined;
}

const AGAIN = "không tạo được tệp. Bấm tải lại; nếu vẫn lỗi, báo quản trị trường.";
const FAILED: Record<string, string> = {
  source_not_found: "bài không còn, hoặc bạn không còn quyền xem. Tải lại trang để xem.",
  too_long:
    "tạo tệp mất quá nhiều thời gian nên đã dừng. Cần bớt công thức hoặc hình trong bài rồi tải lại.",
  too_large:
    "bài quá dài hoặc có quá nhiều hình. Cần bớt hình hoặc tách thành nhiều bài rồi tải lại.",
  unavailable: "máy chủ thiếu phần mềm để tạo tệp này. Báo quản trị trường.",
  interrupted: "việc tạo tệp bị dừng giữa chừng. Bấm tải lại.",
};

/** The letters one by one; one that shows nothing (a control, a space of no width) in words. */
const named = (letters: string) =>
  [
    ...new Set(
      Array.from(letters, (letter) =>
        /[\p{Cc}\p{Cf}\p{Z}\p{DI}]/u.test(letter) ? "một ký tự ẩn" : letter,
      ),
    ),
  ].join(", ");

/** Why a build failed and what to do about it. `orWord`: a Word file is on offer beside this one,
 * which is drawn with the fonts of whoever opens it. */
export function buildFailed({ error, letters }: Export, orWord: boolean): string {
  if (error === "letters_not_printed")
    return `không in được các chữ: ${named(letters)}. Cần thay các chữ đó trong bài rồi tải lại${orWord ? ", hoặc thử tải Word" : ""}.`;
  return FAILED[error] ?? AGAIN;
}
