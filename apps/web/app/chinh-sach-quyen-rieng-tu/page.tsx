import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CHINH_SACH_CONG_BO } from "./cong-bo";
import { NoiDungChinhSach } from "./noi-dung";

export const metadata: Metadata = {
  title: "Chính sách quyền riêng tư — Hưng Nghiệp Cùng AI",
  robots: CHINH_SACH_CONG_BO ? undefined : { index: false, follow: false },
};

/** `/chinh-sach-quyen-rieng-tu`: 404 cho tới khi `CHINH_SACH_CONG_BO` bật. */
export default function ChinhSachQuyenRiengTuPage() {
  if (!CHINH_SACH_CONG_BO) notFound();
  return <NoiDungChinhSach />;
}
