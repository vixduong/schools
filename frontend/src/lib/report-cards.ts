import type { Me } from "@/api/client";
import type {
  CardEventKind,
  CardStatus,
  NotMade,
  CardDetail,
  ReportCard,
  SignatureStep,
  SigningStatus,
} from "@/api/report-cards";
import { reach } from "@/lib/capabilities";
import { DRF_DENIED } from "@/lib/grades";
import { FormFailure, refusal } from "@/lib/messages";

export const NO_PROVIDER = "Trường chưa kết nối dịch vụ ký số nên chưa ký được.";

/** Whether some signing row of the matrix reaches the member; the others are refused the list. */
export function signsCards(me: Me): boolean {
  return ["sign_subject", "sign_class", "sign_principal"].some((a) =>
    reach(me, `report_card.${a}`),
  );
}

/** The chain, in order, with the status of the cards that wait for each step. */
export const STEPS: { step: SignatureStep; status: CardStatus; label: string }[] = [
  { step: "subject", status: "signing_subjects", label: "Giáo viên bộ môn" },
  { step: "homeroom", status: "signing_homeroom", label: "Giáo viên chủ nhiệm" },
  {
    step: "principal",
    status: "signing_principal",
    label: "Hiệu trưởng hoặc người được ủy quyền",
  },
  { step: "school", status: "signing_school", label: "Chữ ký số của trường" },
];

export const STEP_NAME = Object.fromEntries(STEPS.map((s) => [s.step, s.label]));

export const CARD_STATUS: Record<CardStatus, string> = {
  signing_subjects: "Chờ giáo viên bộ môn ký",
  signing_homeroom: "Chờ giáo viên chủ nhiệm ký",
  signing_principal: "Chờ hiệu trưởng ký",
  signing_school: "Chờ chữ ký số của trường",
  issued: "Đã phát hành",
  revoked: "Đã thu hồi",
};

export const CARD_EVENT: Record<CardEventKind, string> = {
  made: "Lập",
  issued: "Phát hành",
  revoked: "Thu hồi",
  viewed: "Xem",
  copy_issued: "Cấp bản sao",
  downloaded: "Tải tệp",
};

const signedOf = ({ subjects }: ReportCard | CardDetail) =>
  subjects
    .filter((s) => s.signed)
    .map((s) => s.subject)
    .sort()
    .join();

/** Whether an opened card still says of itself what its row does. */
export const sameState = (row: ReportCard, card: CardDetail) =>
  row.status === card.status && signedOf(row) === signedOf(card);

/** Why a student has no card yet. */
export function notMadeWhy({ reason, card_class }: NotMade): string {
  const words: Record<NotMade["reason"], string> = {
    learning: "Chưa có kết quả học tập cả năm",
    conduct: "Chưa có kết quả rèn luyện cả năm",
    rating: "Chưa có xếp loại cả năm",
    rules: "Quy định đánh giá chưa đủ để xét lên lớp hoặc danh hiệu",
    first_semester_open: "Học kỳ I chưa khóa ở lớp học sinh học khi đó",
    card_in_other_class: `Đang có học bạ ở lớp ${card_class}; thu hồi học bạ đó trước`,
  };
  return words[reason] ?? "Không rõ lý do";
}

const REFUSED: Record<string, string> = {
  term_running: "Chưa đến ngày cuối của học kỳ cuối năm học nên chưa lập được học bạ.",
  semester_open: "Học kỳ cuối của năm học chưa khóa cho lớp này nên chưa lập được học bạ.",
  wrong_state: "Học bạ này đã thu hồi trước đó. Đóng lại để xem.",
  no_credential: "Bạn chưa có tài khoản ký số. Nhập ở đầu trang rồi ký.",
  already_waiting: "Có học bạ đang chờ ở một yêu cầu ký khác. Đợi yêu cầu đó xong rồi ký.",
  no_provider: NO_PROVIDER,
};
export const NO_SCHOOL_CREDENTIAL = "Trường chưa có tài khoản ký số. Nhập ở đầu trang rồi ký.";
const CHANGED = "Học bạ đã thay đổi từ lúc bạn mở trang. Xem lại rồi ký.";

const NOT_DONE =
  "Yêu cầu ký không hoàn tất. Học bạ hoặc quyền ký có thể đã thay đổi, hoặc dịch vụ ký số gặp lỗi.";

/** What became of a signing request, of the cards it names only. Only `signed` signs anything. */
export const SIGNING_STATUS: Record<SigningStatus, string> = {
  waiting: "Đang chờ bạn xác nhận. Mở ứng dụng ký số trên điện thoại để xác nhận.",
  signed: "Đã ký xong các học bạ trong yêu cầu.",
  refused: "Yêu cầu ký đã bị từ chối trên điện thoại. Không học bạ nào trong yêu cầu này được ký.",
  expired: NOT_DONE,
  failed: NOT_DONE,
};

/** A download that found no file (the API's 404), by whether the member may build it. */
export const noFile = (what: string, canBuild: boolean) =>
  canBuild
    ? `${what} Bấm “Tạo tệp”, đợi xong rồi tải.`
    : `${what} Ban giám hiệu tạo tệp xong thì bạn tải được.`;

/** A refused make, revoke, signing request or signer's account in Vietnamese. */
export function cardFailure(status: number, body: unknown): Error {
  const generic = "Không thực hiện được. Tải lại trang để xem.";
  if (status === 403) {
    const detail = (body as { detail?: string } | undefined)?.detail;
    return new FormFailure(
      detail === DRF_DENIED ? "Bạn không còn quyền với việc này. Tải lại trang để xem." : generic,
      {},
    );
  }
  if (status !== 400 && status !== 409) return refusal(status, body, generic);
  const refused = body as
    | {
        status?: string[];
        reason?: string[];
        cards?: unknown;
        credential_id?: string[];
        constraint?: string[];
      }
    | undefined;
  if (refused?.reason?.length)
    return new FormFailure(undefined, {
      reason: refused.reason.includes("too_long")
        ? "Lý do tối đa 500 ký tự."
        : "Cần ghi lý do thu hồi.",
    });
  if (refused?.credential_id?.length)
    return new FormFailure(undefined, {
      credential_id: "Cần ghi tên tài khoản, tối đa 200 ký tự.",
    });
  if (refused?.constraint?.includes("signercredential_one_signer_per_account"))
    return new FormFailure(undefined, {
      credential_id:
        "Tài khoản này đã có người ký khác dùng. Mỗi người ký và trường dùng tài khoản riêng.",
    });
  if (refused?.cards) return new FormFailure(CHANGED, {});
  if (refused?.constraint?.length)
    return new FormFailure(
      "Không làm được vì một quy định của hệ thống. Hãy liên hệ nhà trường.",
      {},
    );
  return new FormFailure(REFUSED[refused?.status?.[0] ?? ""] ?? generic, {});
}
