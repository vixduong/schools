import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const NO_RIGHT = "Bạn không còn quyền viết câu hỏi và bài giảng. Tải lại trang để xem.";
const NO_UPLOAD = "Không tải được hình lên. Thử lại hoặc chọn hình khác.";

export const FILE_REFUSED: Record<string, string> = {
  required: "Chọn một tệp hình.",
  too_large: "Hình lớn hơn 5 MB. Chọn hình nhỏ hơn.",
  too_many_pixels: "Hình lớn hơn 20 triệu điểm ảnh. Thu nhỏ hình rồi thử lại.",
  unsupported_type: "Tệp này không phải hình PNG, JPEG hoặc WebP, hoặc đã hỏng.",
};

export const MAX_MOLECULE_BYTES = 1024 * 1024;
export const MOLECULE_REFUSED: Record<string, string> = {
  required: "Chọn một tệp phân tử hoặc dán nội dung của tệp.",
  too_large: "Tệp phân tử lớn hơn 1 MB. Chọn tệp nhỏ hơn.",
  unsupported_type: "Đây không phải tệp PDB hoặc SDF, hoặc tệp đã hỏng.",
};
export const MAX_STRUCTURE_BYTES = 50_000; // of the server
export const STRUCTURE_REFUSED = {
  empty: "Chưa có hình. Vẽ công thức, hoặc nhập SMILES hay molfile.",
  unreadable: "Chưa đọc được. Cần một SMILES như CCO, hoặc cả nội dung của tệp molfile (V2000).",
  v3000: "Molfile kiểu V3000 chưa đọc được. Lưu lại thành kiểu V2000 rồi thử lại.",
  smiles_too_long: "SMILES dài quá 500 ký tự. Vẽ công thức ngắn hơn.",
  too_large: "Tệp lớn quá 50 kB. Chọn tệp chỉ có một công thức.",
  too_many_atoms: "Công thức có quá 200 nguyên tử. Vẽ công thức nhỏ hơn.",
  too_many_rings: "Công thức có quá 20 vòng. Vẽ công thức nhỏ hơn.",
  bad_label: "Nhãn của một nguyên tử có ký tự không dùng được. Dùng chữ không dấu, không có < > &.",
};
export const FIGURE_REFUSED: Record<string, string> = {
  too_large: "Hình quá nặng nên không lưu được. Bớt hình vẽ rồi thử lại.",
  too_complex: "Hình có quá nhiều nét nên không lưu được. Bớt hình vẽ rồi thử lại.",
  empty: "Bảng chưa có gì. Thêm hình, trục hoặc lưới rồi thử lại.",
};

const NOT_CONTENT =
  "Phần này có nội dung không lưu được. Xóa phần vừa dán hoặc vừa thêm rồi lưu lại.";
const TOO_LONG = "Nội dung quá dài. Bỏ bớt rồi lưu lại.";
/** Why the server refused a document (`backend/content/schema.py`). */
const DOCUMENT: Record<string, string> = {
  required: "Cần nhập nội dung.",
  image_not_allowed: "Lời dặn không thêm được hình. Xóa hình rồi lưu lại.",
  bad_link:
    "Có liên kết không dùng được. Địa chỉ phải bắt đầu bằng https:// và không có khoảng trắng.",
  image_not_found: "Có hình không dùng được ở đây. Xóa hình rồi thêm lại bằng nút Hình ảnh.",
  figure_not_found: "Có hình vẽ không dùng được ở đây. Xóa hình rồi thêm lại bằng nút Chèn hình.",
  file_not_found: "Có phân tử 3D không dùng được ở đây. Xóa hình rồi thêm lại bằng nút Chèn hình.",
  bad_text: "Chữ trên hình có ký tự không dùng được. Mở hình đó, sửa chữ rồi lưu lại.",
  bad_expression: "Có đồ thị viết sai công thức hàm số. Mở hình đó, sửa công thức rồi lưu lại.",
  too_many_elements: "Một hình có quá nhiều phần. Mở hình đó, bớt đi rồi lưu lại.",
  latex_command:
    "Công thức dùng lệnh không được phép (liên kết, hình hoặc tự đặt lệnh). Sửa công thức rồi lưu lại.",
  latex_too_long: "Một công thức dài hơn 2.000 ký tự. Tách thành nhiều công thức.",
  too_many_images: "Mỗi phần chỉ có tối đa 20 hình.",
  too_many_nodes: TOO_LONG,
  too_large: TOO_LONG,
  too_deep: "Danh sách hoặc bảng lồng nhau quá nhiều lớp.",
};

/** The refusal that is about the person's role, or any other than a 400. */
function notABadRequest(status: number, body: unknown, generic: string): Error {
  // The role refusal is DRF's own 403; any other (a failed CSRF check) is not about the role.
  if (status === 403) {
    const detail = (body as { detail?: string } | undefined)?.detail;
    return new FormFailure(detail === DRF_DENIED ? NO_RIGHT : generic, {});
  }
  return refusal(status, body, generic);
}

/** The refusal of an upload in `words` by its code, under `field` where the form has one for it. */
export function uploadFailure(
  status: number,
  body: unknown,
  refused: Record<string, string>,
  field?: string,
): Error {
  if (status !== 400) return notABadRequest(status, body, NO_UPLOAD);
  const [code = ""] = (body as { file?: string[] } | undefined)?.file ?? [];
  const words = refused[code] ?? NO_UPLOAD;
  return field && refused[code]
    ? new FormFailure(undefined, { [field]: words })
    : new FormFailure(words, {});
}

const NOT_SAVED = "Chưa lưu được câu hỏi. Kiểm tra lại rồi lưu lại.";
export const CHANGED = "Câu hỏi này vừa được lưu ở nơi khác.";
const FIELD: Record<string, string> = {
  subject: "Chọn môn.",
  grade_number: "Chọn khối.",
  chapter: "Tên chương tối đa 200 ký tự.",
};
const ANSWER: Record<string, string> = {
  single_choice: "Chọn phương án đúng.",
  true_false: "Chọn đúng hoặc sai cho cả bốn ý.",
  short_answer: "Nhập ít nhất một đáp án; mỗi đáp án tối đa 100 ký tự.",
};

/** The refusal of one document, by its first code. */
export const documentRefused = (codes: unknown) =>
  DOCUMENT[(codes as string[])[0] ?? ""] ?? NOT_CONTENT;

/** The refusal of a save or a copy, under the ids of the form's fields; an option is `option-2` by
 * its place. */
export function questionFailure(status: number, body: unknown, kind = ""): Error {
  if (status !== 400) return notABadRequest(status, body, NOT_SAVED);
  const error = (body ?? {}) as Record<string, unknown>;
  const fields: Record<string, string> = {};
  for (const [name, words] of Object.entries(FIELD)) if (error[name]) fields[name] = words;
  for (const name of ["content", "solution"])
    if (error[name]) fields[name] = documentRefused(error[name]);
  // Codes for all of them, or the wrong ones' errors by their place.
  if (error.options === undefined) {
    // nothing wrong with them
  } else if (Array.isArray(error.options) && typeof error.options[0] === "string")
    fields.answer = documentRefused(error.options);
  else
    for (const [place, wrong] of Object.entries(error.options as object))
      if (wrong?.content) fields[`option-${place}`] = documentRefused(wrong.content);
  if (error.answer) fields.answer ??= ANSWER[kind] ?? NOT_SAVED;
  if (error.expected) return new FormFailure(CHANGED, fields);
  return new FormFailure(Object.keys(fields).length ? undefined : NOT_SAVED, fields);
}
