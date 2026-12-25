import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { type Child, childMenuQuery } from "@/api/portal";
import { MenuDays, MenuUnread, NotChecked } from "@/components/menu-week";
import { Button } from "@/components/ui/button";
import { mondayOf, shiftDay } from "@/lib/attendance";
import { weekText } from "@/lib/menu";
import { schoolClock } from "@/lib/timetable";
import { useNow } from "@/lib/use-now";

/** The School's menu for the family of a Preschool child, a week at a time. */
export function ChildMenuBlock({ child }: { child: Child }) {
  const today = schoolClock(useNow()).day;
  const [chosen, setChosen] = useState<string>();
  const monday = chosen ?? mondayOf(today);
  const menu = useQuery(childMenuQuery(child.id, monday));
  return (
    <section aria-labelledby="child-menu" className="mt-8 grid gap-3">
      <h2 id="child-menu" className="font-serif text-2xl font-bold">
        Thực đơn
      </h2>
      <p role="status" className="font-semibold tabular-nums">
        {weekText(monday, today)}
      </p>
      <div className="flex flex-wrap gap-x-4">
        <Button
          variant="quiet"
          className="max-sm:h-11"
          onClick={() => setChosen(shiftDay(monday, -7))}
        >
          Tuần trước
        </Button>
        <Button
          variant="quiet"
          className="max-sm:h-11"
          onClick={() => setChosen(shiftDay(monday, 7))}
        >
          Tuần sau
        </Button>
      </div>
      <NotChecked />
      <MenuUnread menu={menu} />
      <MenuDays menu={menu} monday={monday} today={today} />
    </section>
  );
}
