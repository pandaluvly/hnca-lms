"use client";

/** `/tai-lieu/viet` — bài mới (`.ai/DC-thu-vien-pr5c-web-viet-bai.md` H1–H8). Bài có sẵn: `/tai-lieu/viet/[id]`. */

import { TrinhSoanBai } from "@/components/tai-lieu/viet/TrinhSoanBai";
import { ReadyMain } from "@/components/ui/states";

export default function VietBaiMoiPage() {
  return (
    <ReadyMain className="pb-10">
      <TrinhSoanBai idBanDau={null} />
    </ReadyMain>
  );
}
