/**
 * Chạy một lần để nạp kho Bé Thông cho bài viết còn thiếu dòng kho (`.ai/DC-tach-bai-doi-khoi-repo.md`).
 *
 *   DATABASE_URL=… node --import tsx src/modules/thu-vien/dong-bo-kho-hang-loat.cli.ts          # chạy thử: chỉ liệt kê
 *   DATABASE_URL=… node --import tsx src/modules/thu-vien/dong-bo-kho-hang-loat.cli.ts --ghi    # ghi thật
 *   … --ghi --id=12,13                                                                         # chỉ các bài này
 *
 * In máy chủ DB (không in mật khẩu) trước khi làm gì, để người chạy thấy đang trỏ vào DB nào.
 */
import { PrismaClient } from "@prisma/client";
import { dongBoKhoHangLoat } from "./dong-bo-kho-hang-loat";
import { ThuVienKhoService } from "./thu-vien-kho.service";

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Thiếu DATABASE_URL.");
  const ghi = process.argv.includes("--ghi");
  const thamSoId = process.argv.find((a) => a.startsWith("--id="));
  const chiId = thamSoId === undefined ? undefined : thamSoId.slice("--id=".length).split(",").map((x) => BigInt(x.trim()));
  const { host, pathname } = new URL(url);
  console.log(`DB: ${host}${pathname} · ${ghi ? "GHI THẬT" : "chạy thử"}${chiId ? ` · chỉ id ${chiId.join(", ")}` : ""}`);

  const prisma = new PrismaClient();
  try {
    const { canNap, daNap } = await dongBoKhoHangLoat(prisma, new ThuVienKhoService(), ghi, chiId);
    console.log(`Bài cần nạp kho: ${canNap.length}${canNap.length > 0 ? ` (id ${canNap.join(", ")})` : ""}`);
    if (ghi) console.log(`Đã nạp: ${daNap}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
