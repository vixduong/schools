import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { meQuery } from "@/api/queries";
import { PageHead } from "@/components/page-head";
import { reach } from "@/lib/capabilities";

export const Route = createFileRoute("/_app/setup/")({ component: Screen });

const PAGES = [
  {
    to: "/setup/subjects",
    right: "school.configure",
    name: "Môn học",
    line: "Môn học tiểu học của từng môn.",
  },
  {
    to: "/setup/subject-loads",
    right: "school.configure",
    name: "Số tiết các môn",
    line: "Số tiết một năm của mỗi môn theo khối.",
  },
  {
    to: "/setup/rating-schemes",
    right: "school.configure",
    name: "Xếp loại nội bộ",
    line: "Bộ xếp loại riêng của trường, không ghi vào học bạ.",
  },
  {
    to: "/setup/channels",
    right: "channel.configure",
    name: "Tin nhắn Zalo và SMS",
    line: "Bật, tắt, hạn mức tháng và chi phí gửi thông báo cho phụ huynh.",
  },
  {
    to: "/setup/guardians",
    right: "school.configure",
    name: "Phụ huynh đón trẻ",
    line: "Phụ huynh nào không được đón trẻ mầm non.",
  },
  {
    to: "/setup/observation",
    right: "observation.set_marks",
    name: "Đánh giá mầm non",
    line: "Dùng hay không dùng đánh dấu trong đánh giá giai đoạn.",
  },
  {
    to: "/setup/menu",
    right: "menu.write",
    name: "Thực đơn",
    line: "Món ăn từng ngày của trẻ mầm non, theo tuần.",
  },
] as const;

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  const pages = PAGES.filter(
    // The menu alone has readers without a setup page: teachers open it from the first page.
    ({ to, right }) => (to === "/setup/menu" ? reach(me, right) === "write" : reach(me, right)),
  );
  const open = pages.length > 0;
  return (
    <section className="grid gap-6">
      <PageHead
        title="Thiết lập"
        lead={
          open
            ? "Những phần khai báo của trường."
            : "Bạn không có quyền xem phần thiết lập của trường."
        }
        art="subjects"
      />
      {open && (
        <ul aria-label="Các trang thiết lập" className="max-w-2xl divide-y divide-border">
          {pages.map((page) => (
            <li key={page.to} className="grid gap-1 py-3">
              <Link to={page.to} className="w-fit font-semibold underline underline-offset-4">
                {page.name}
              </Link>
              <p className="text-sm text-ink-3">{page.line}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
