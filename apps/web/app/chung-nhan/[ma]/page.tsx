"use client";

/** `/chung-nhan/[ma]` — tra cứu chứng nhận công khai, không cần đăng nhập. */

import { use } from "react";
import { Logo } from "@/components/brand/Logo";
import { ChungNhanLookup } from "@/components/chung-nhan/ChungNhanLookup";

export default function ChungNhanPage({ params }: { params: Promise<{ ma: string }> }) {
  const { ma } = use(params);
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-[608px] flex-col items-center gap-6 px-6 py-10 md:py-[72px]">
      <Logo />
      <h1 className="sr-only">Tra cứu chứng nhận</h1>
      <div className="w-full">
        <ChungNhanLookup ma={decodeURIComponent(ma)} />
      </div>
      <p className="kieu-caption text-center text-text-tertiary">Trang tra cứu chính thức của Hưng Nghiệp Cùng AI</p>
    </main>
  );
}
