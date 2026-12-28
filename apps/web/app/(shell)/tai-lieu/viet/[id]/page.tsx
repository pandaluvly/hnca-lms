"use client";

/** `/tai-lieu/viet/[id]` — sửa bài của chính mình (nháp, cần sửa, đã đăng), hoặc xem trước bài đang chờ duyệt. */

import { use } from "react";
import { TrinhSoanBai } from "@/components/tai-lieu/viet/TrinhSoanBai";
import { ReadyMain } from "@/components/ui/states";

export default function VietBaiCoSanPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  return (
    <ReadyMain className="pb-10">
      <TrinhSoanBai idBanDau={id} />
    </ReadyMain>
  );
}
