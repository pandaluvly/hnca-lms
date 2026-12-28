import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Tra cứu chứng nhận — Hưng Nghiệp Cùng AI",
  robots: { index: false, follow: false },
};

export default function ChungNhanLayout({ children }: { children: ReactNode }) {
  return children;
}
