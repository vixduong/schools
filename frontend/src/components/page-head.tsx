import type { ReactNode } from "react";
import attendance from "@/art/attendance.webp";
import gradebook from "@/art/gradebook.webp";
import guardian from "@/art/guardian.webp";
import notices from "@/art/notices.webp";
import subjects from "@/art/subjects.webp";
import timetable from "@/art/timetable.webp";
import today from "@/art/today.webp";

const ART = { attendance, gradebook, guardian, notices, subjects, timetable, today };

/** The top of every screen: its title on exercise-book ruling, with the drawing of its job. */
export function PageHead({
  title,
  lead,
  art,
  id,
  children,
}: {
  title: ReactNode;
  lead?: ReactNode;
  art: keyof typeof ART;
  id?: string;
  children?: ReactNode;
}) {
  return (
    <header className="page-head pen-under grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-4">
      <div className="py-4">
        <h1 id={id} className="font-serif text-4xl leading-tight font-bold sm:text-5xl">
          {title}
        </h1>
        {lead && <p className="mt-1 text-ink-3">{lead}</p>}
        {children}
      </div>
      <img src={ART[art]} alt="" width={390} height={291} className="w-28 sm:w-48" />
    </header>
  );
}
