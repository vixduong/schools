import { XIcon } from "lucide-react";
import { type OnlineTestDetail, useTeaching } from "@/api/online-tests";
import { Field } from "@/components/auth-page";
import { PartForm, type TestPart } from "@/components/online-test-part";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { sayTime, type TypedClass } from "@/lib/online-tests";

export function TestClasses({ test }: { test: OnlineTestDetail }) {
  if (test.classes.length === 0)
    return <p className="italic text-ink-3">Bài chưa giao cho lớp nào.</p>;
  return (
    <ul className="grid gap-1">
      {test.classes.map((c) => (
        <li key={c.school_class}>
          <span className="font-semibold">{c.school_class_name}</span>:{" "}
          <span className="tabular-nums">
            {sayTime(c.opens_at)} đến {sayTime(c.closes_at)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The classes of one's own test, each with its window in the School's time. A published test lets
 * only an end move, later. */
export function EditClasses({
  test,
  part,
}: {
  test: OnlineTestDetail;
  part: TestPart<TypedClass[]>;
}) {
  const { terms, classesOf, isError } = useTeaching(test.subject);
  const published = test.status === "published";
  // Last year's copy: no class can be given to it until its term is one of this year's.
  const past = !published && terms.length > 0 && !terms.some(([term]) => term === test.term);
  const classes = part.value;
  const free = classesOf(test.term).filter((k) => !classes.some((c) => c.school_class === k.id));

  const set = (schoolClass: number, name: "opens_at" | "closes_at", value: string) =>
    part.change((current) =>
      current.map((c) => (c.school_class === schoolClass ? { ...c, [name]: value } : c)),
    );

  return (
    <PartForm part={part} conflict="lớp và giờ" saveLabel="Lưu lớp và giờ">
      <p className="text-sm text-ink-3">
        {published
          ? "Bài đã phát hành: chỉ lùi được giờ đóng."
          : `Giờ Việt Nam. Từ lúc mở đến lúc đóng phải đủ ${test.minutes} phút.`}
      </p>
      {classes.length === 0 && <p className="italic text-ink-3">Bài chưa giao cho lớp nào.</p>}
      {classes.map((c) => (
        <div
          key={c.school_class}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3 sm:grid-cols-[4rem_minmax(0,1fr)_minmax(0,1fr)_auto]"
        >
          <p className="self-center font-semibold">{c.name}</p>
          {(
            [
              ["opens_at", "Mở lúc"],
              ["closes_at", "Đóng lúc"],
            ] as const
          ).map(([name, label]) => (
            <div key={name} className="max-sm:col-span-2">
              <Field id={`${name}-${c.school_class}`} label={`${label}, lớp ${c.name}`}>
                <Input
                  id={`${name}-${c.school_class}`}
                  type="datetime-local"
                  lang="vi"
                  disabled={published && name === "opens_at"}
                  value={c[name]}
                  onChange={(event) => set(c.school_class, name, event.target.value)}
                />
              </Field>
            </div>
          ))}
          {!published && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="max-sm:col-start-2 max-sm:row-start-1"
              aria-label={`Bỏ lớp ${c.name}`}
              title={`Bỏ lớp ${c.name}`}
              onClick={() => {
                part.change((current) => current.filter((k) => k.school_class !== c.school_class));
                setTimeout(() => document.getElementById("add-class")?.focus());
              }}
            >
              <XIcon aria-hidden="true" className="size-4" />
            </Button>
          )}
        </div>
      ))}
      {past && (
        <p className="text-sm font-semibold">
          Bài đang ở học kỳ của năm trước. Đổi Học kỳ ở phần Thông tin rồi lưu trước khi thêm lớp.
        </p>
      )}
      {!published && (
        <div className="max-w-48">
          <Field id="add-class" label="Thêm lớp">
            <NativeSelect
              id="add-class"
              value=""
              onChange={(event) => {
                const added = free.find((k) => k.id === Number(event.target.value));
                if (!added) return;
                // The hours of the class above: most often the same.
                const last = classes.at(-1);
                part.change((current) => [
                  ...current,
                  {
                    school_class: added.id,
                    name: added.name,
                    opens_at: last?.opens_at ?? "",
                    closes_at: last?.closes_at ?? "",
                  },
                ]);
              }}
            >
              <option value="">{free.length ? "Chọn lớp" : "Không còn lớp nào"}</option>
              {free.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.name}
                </option>
              ))}
            </NativeSelect>
          </Field>
        </div>
      )}
      {isError && (
        <p role="alert" className="text-sm text-destructive">
          Không tải được các lớp bạn dạy. Tải lại trang.
        </p>
      )}
    </PartForm>
  );
}
