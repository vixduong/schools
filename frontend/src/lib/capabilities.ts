import type { Me } from "@/api/client";

/** What the signed-in member may do with an action: "write", "read" (view only), or nothing. */
export function reach(me: Me, action: string): "write" | "read" | undefined {
  const scopes = me.capabilities.find((c) => c.action === action)?.scopes ?? [];
  if (scopes.some((s) => s.access === "write")) return "write";
  return scopes.length ? "read" : undefined;
}

/** Whether the member may do an action for one student: their own, or one linked to them. */
export const reachesStudent = (me: Me, action: string, student: number) =>
  !!me.capabilities
    .find((c) => c.action === action)
    ?.scopes.some((s) => s.access === "write" && s.students?.includes(student));

/** Whether the member may do an action in one class: one who may read in the whole School may write
 * in the class of their own alone. */
export const writesClass = (me: Me, action: string, schoolClass: number) =>
  !!me.capabilities
    .find((c) => c.action === action)
    ?.scopes.some(
      (s) =>
        s.access === "write" && (s.kind === "school" || s.school_classes?.includes(schoolClass)),
    );

/** Whether lessons are given to the member to read: to a student, through their class. */
export const readsLessons = (me: Me) =>
  !!me.capabilities
    .find((c) => c.action === "lessons.view")
    ?.scopes.some((s) => s.kind === "latest_class");

/** Whether the School's menu is open to a member of staff: the matrix lets every homeroom teacher
 * read it, the server only those of a Preschool class. */
export const readsMenu = (me: Me): boolean =>
  reach(me, "menu.write") === "write" ||
  me.role_assignments.some((r) => r.role === "homeroom_teacher" && r.level_kind === "preschool");

/** Whether the member teaches in Preschool classes alone, and so has no gradebook and no periods. */
export const preschoolOnly = ({ role_assignments: roles }: Me): boolean =>
  roles.length > 0 && roles.every((r) => r.level_kind === "preschool");
