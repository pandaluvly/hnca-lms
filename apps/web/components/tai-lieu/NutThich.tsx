"use client";

/**
 * Nút "Thích · n" cuối bài (frame 494:5077, 469:4506): đổi ngay khi bấm rồi mới gọi API; API lỗi thì trả về số cũ và báo bằng
 * toast lỗi có "Thử lại" (luật phản hồi `ui-patterns-chung.md` §2). Đang chờ API thì bấm thêm không ăn, để số cuối cùng luôn
 * là kết quả server trả. Trạng thái đang thích: chữ đậm hơn, màu nhấn, tim đặc, kèm `aria-pressed`.
 */

import { useRef, useState } from "react";
import { Heart } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
import { boThichBai, soCoDauCham, thichBai } from "@/lib/tai-lieu-tuong-tac";
import { cn } from "@/lib/utils";
import type { NoiDungThongBao } from "./viet/ThongBaoNoi";

interface TrangThaiThich {
  readonly daThich: boolean;
  readonly so: number;
}

export function NutThich({
  baiId,
  daThichBanDau,
  soBanDau,
  onThongBao,
  onChuaDangNhap,
}: {
  readonly baiId: string;
  readonly daThichBanDau: boolean;
  readonly soBanDau: number;
  readonly onThongBao: (thongBao: NoiDungThongBao) => void;
  readonly onChuaDangNhap: () => void;
}) {
  const [thich, setThich] = useState<TrangThaiThich>({ daThich: daThichBanDau, so: soBanDau });
  const dangGui = useRef(false);

  async function doi(): Promise<void> {
    if (dangGui.current) return;
    dangGui.current = true;
    const truoc = thich;
    const muonThich = !truoc.daThich;
    setThich({ daThich: muonThich, so: Math.max(0, truoc.so + (muonThich ? 1 : -1)) });
    try {
      const ketQua = await (muonThich ? thichBai(baiId) : boThichBai(baiId));
      setThich({ daThich: ketQua.da_thich, so: ketQua.so_thich });
    } catch (err) {
      setThich(truoc);
      if (err instanceof ApiError && err.kind === "unauthorized") {
        onChuaDangNhap();
      } else {
        onThongBao({ kieu: "loi", chu: muonThich ? "Chưa thích được bài này." : "Chưa bỏ thích được bài này.", thuLai: () => void doi() });
      }
    } finally {
      dangGui.current = false;
    }
  }

  return (
    <Button
      variant="secondary"
      aria-pressed={thich.daThich}
      onClick={() => void doi()}
      className={cn(thich.daThich && "text-primary-ink kieu-body-strong")}
    >
      <Heart aria-hidden="true" strokeWidth={1.8} className={cn(thich.daThich && "fill-current")} />
      <span aria-live="polite">Thích · {soCoDauCham(thich.so)}</span>
    </Button>
  );
}
