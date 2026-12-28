import { Book, BookOpen, Calendar, ClipboardList, GraduationCap, House, PenLine, Settings, ShieldCheck, User, Users, type LucideIcon } from "lucide-react";
import type { NavIcon } from "@/lib/nav";

/** Icon của mục nav theo tên — dùng chung sidebar, thanh tab dưới và menu ☰. `book-closed` của Figma là `Book` của lucide-react 0.460. */
export const NAV_ICON: Record<NavIcon, LucideIcon> = {
  home: House,
  calendar: Calendar,
  "clipboard-list": ClipboardList,
  "book-open": BookOpen,
  "book-closed": Book,
  "graduation-cap": GraduationCap,
  "shield-check": ShieldCheck,
  user: User,
  users: Users,
  settings: Settings,
  "pen-line": PenLine,
};
