"use client";

import { use } from "react";
import { StaffGanLopScreen } from "@/components/staff/StaffGanLopScreen";

export default function QuanTriGanLopPage({ params }: { params: Promise<{ userId: string }> }) {
  const { userId } = use(params);
  return <StaffGanLopScreen userId={userId} />;
}
