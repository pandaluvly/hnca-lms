"use client";

/**
 * `/check-in/[sessionId]?t=<mã>` — DR D17, Plan F Task 4. Trang chỉ đọc `sessionId` từ URL động;
 * toàn bộ trạng thái/logic sống trong `CheckInScreen` (`components/checkin/CheckInScreen.tsx`) —
 * KHÔNG đặt spec ở thư mục này (xem docstring `CheckInScreen.tsx`: `node:test` coi `[sessionId]`
 * trong đường dẫn FILE SPEC là glob, chạy 0 test âm thầm).
 */

import { use } from "react";
import { CheckInScreen } from "@/components/checkin/CheckInScreen";

export default function CheckInPage({ params }: { params: Promise<{ sessionId: string }> }) {
  const { sessionId } = use(params);
  return <CheckInScreen sessionId={Number(sessionId)} />;
}
