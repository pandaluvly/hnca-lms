"use client";

import { useEffect, useState } from "react";
import { Link as LinkIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

/** "Chép link" cuối bài: chép địa chỉ trang đang xem, báo "Đã chép link" 4 giây. */
export function ChepLink() {
  const [daChep, setDaChep] = useState(false);
  useEffect(() => {
    if (!daChep) return;
    const hen = window.setTimeout(() => setDaChep(false), 4000);
    return () => window.clearTimeout(hen);
  }, [daChep]);
  async function chep() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setDaChep(true);
    } catch {
      setDaChep(false);
    }
  }
  return (
    <Button variant="ghost" onClick={() => void chep()}>
      <LinkIcon aria-hidden="true" strokeWidth={1.8} />
      <span aria-live="polite">{daChep ? "Đã chép link" : "Chép link"}</span>
    </Button>
  );
}
