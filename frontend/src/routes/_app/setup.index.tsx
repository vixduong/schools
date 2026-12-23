import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { meQuery } from "@/api/queries";
import { PageHead } from "@/components/page-head";
import { reach } from "@/lib/capabilities";

export const Route = createFileRoute("/_app/setup/")({ component: Screen });

const PAGES = [
  { to: "/setup/subjects", name: "Môn học", line: "Môn học tiểu học của từng môn." },
  {
    to: "/setup/subject-loads",
    name: "Số tiết các môn",
    line: "Số tiết một năm của mỗi môn theo khối.",
  },
  {
    to: "/setup/rating-schemes",
    name: "Xếp loại nội bộ",
    line: "Bộ xếp loại riêng của trường, không ghi vào học bạ.",
  },
] as const;

function Screen() {
  const { data: me } = useSuspenseQuery(meQuery);
  // All three pages open with the same right.
  const open = reach(me, "school.configure") !== undefined;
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
          {PAGES.map((page) => (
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
