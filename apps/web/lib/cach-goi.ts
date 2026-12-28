import { cachGoi, deriveTenGoi, vietHoaCachGoi } from "@hnca/assistant/copy";
import type { MeProfile } from "./schemas";

export function cachGoiTuMe(me: MeProfile | null): string {
  return cachGoi(me?.danh_xung, deriveTenGoi(me?.ho_ten));
}

export function cachGoiVietHoaTuMe(me: MeProfile | null): string {
  return vietHoaCachGoi(cachGoiTuMe(me));
}

/** Danh xưng không kèm tên: "anh", "chị", hoặc "anh/chị" khi chưa biết. */
export function danhXungTuMe(me: MeProfile | null): string {
  return cachGoi(me?.danh_xung ?? "", null);
}

export function danhXungVietHoaTuMe(me: MeProfile | null): string {
  return vietHoaCachGoi(danhXungTuMe(me));
}
