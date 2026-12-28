import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../common/database/prisma.service";
import { HncaException } from "../../common/exceptions/hnca.exception";
import type { ResolvedWebUser } from "../../common/types/request-context.types";
import { AuditWriterService } from "../audit/audit-writer.service";
import type { AuditContext } from "../audit/audit.types";
import { StorageService } from "../storage/storage.service";
import type { ListBaiQuery } from "./thu-vien.dto";
import { ThuVienAccessService } from "./thu-vien-access.service";
import { ThuVienRepository, type BaiCursor, type BaiRow, type SachRow } from "./thu-vien.repository";
import {
  THU_VIEN_PAGE_SIZE,
  THU_VIEN_SEARCH_LIMIT,
  THU_VIEN_TAC_GIA_NOI_BAT,
  THU_VIEN_URL_TTL_SECONDS,
  type BaiDetailDto,
  type BaiItemDto,
  type BaiListDto,
  type SachDetailDto,
  type SachItemDto,
  type SachTaiDto,
  type TacGiaPageDto,
  type TongQuanDto,
} from "./thu-vien.types";

const SACH_EXTENSION: Readonly<Record<string, string>> = {
  "application/pdf": "pdf",
  "application/epub+zip": "epub",
};

const CURSOR_MICRO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** Cursor bền theo `(ghim, dang_luc, id)`: bài cùng `dang_luc` vẫn không lặp, không sót giữa hai trang. */
export function encodeBaiCursor(cursor: BaiCursor): string {
  return Buffer.from(JSON.stringify({ g: cursor.ghim ? 1 : 0, d: cursor.dangLucMicro, i: cursor.id.toString() }), "utf8").toString("base64url");
}

export function decodeBaiCursor(raw: string): BaiCursor {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) throw new Error("shape");
    const { g, d, i } = parsed as { g?: unknown; d?: unknown; i?: unknown };
    if ((g !== 0 && g !== 1) || typeof d !== "string" || !CURSOR_MICRO.test(d) || typeof i !== "string" || !/^[1-9][0-9]{0,18}$/.test(i)) {
      throw new Error("shape");
    }
    // Regex chỉ kiểm hình dạng; ngày giờ không có thật (tháng 13, 30/02, năm 0000 — Postgres không có năm 0) phải bị
    // chặn ở đây, không để Postgres ném 500.
    const giay = d.slice(0, 19);
    const thu = new Date(`${giay}Z`);
    if (Number.isNaN(thu.getTime()) || thu.getUTCFullYear() < 1 || thu.toISOString().slice(0, 19) !== giay) throw new Error("date");
    return { ghim: g === 1, dangLucMicro: d, id: BigInt(i) };
  } catch {
    throw new HncaException({ code: "VALIDATION_FAILED", message: "Invalid cursor." });
  }
}

/** Escape `%`, `_` và ký tự escape `!` để `q` luôn là chữ thường, không phải mẫu. */
export function escapeLike(q: string): string {
  return `%${q.replace(/[!%_]/g, (c) => `!${c}`)}%`;
}

function notFound(message: string): HncaException {
  return new HncaException({ code: "NOT_FOUND", message });
}

/**
 * Phần ĐỌC của mục Tài liệu (`.ai/DC-thu-vien-pr1-doc-bai.md` T2). Mọi phương thức công khai mở đầu bằng cổng quyền đọc
 * `ThuVienAccessService`, nên route REST và tool MCP (đi qua đúng các phương thức này) không thể lệch quyền.
 */
@Injectable()
export class ThuVienService {
  constructor(
    private readonly access: ThuVienAccessService,
    private readonly repository: ThuVienRepository,
    private readonly storage: StorageService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditWriterService,
  ) {}

  async listBai(user: ResolvedWebUser, query: ListBaiQuery): Promise<BaiListDto> {
    await this.access.assertCoQuyenDoc(user);
    return this.listPage(
      {
        nhom: query.nhom,
        tacGiaId: query.tac_gia === undefined ? undefined : BigInt(query.tac_gia),
        dangTheoDoiBoi: query.dang_theo_doi === undefined ? undefined : BigInt(user.userId),
        cursor: query.cursor === undefined ? undefined : decodeBaiCursor(query.cursor),
      },
    );
  }

  async getBai(user: ResolvedWebUser, slug: string): Promise<BaiDetailDto> {
    await this.access.assertCoQuyenDoc(user);
    const row = await this.repository.findBaiBySlug(slug, BigInt(user.userId));
    if (row === null) throw notFound("Không tìm thấy bài viết.");
    const anh = await this.repository.listAnhCuaBai(row.id);
    const item = await this.toItem(row);
    return {
      ...item,
      tac_gia: { ...item.tac_gia, da_theo_doi: row.da_theo_doi },
      id: row.id.toString(),
      noi_dung_md: row.noi_dung_md,
      da_thich: row.da_thich,
      goi_y_hoi_be_thong: row.goi_y_hoi_be_thong,
      anh: await Promise.all(anh.map(async (a) => ({ id: a.id.toString(), url: await this.sign(a.r2_key) }))),
    };
  }

  async tongQuan(user: ResolvedWebUser): Promise<TongQuanDto> {
    await this.access.assertCoQuyenDoc(user);
    const nguoiXem = BigInt(user.userId);
    const [nhom, tacGia, soDangTheoDoi] = await Promise.all([
      this.repository.soBaiTheoNhom(),
      this.repository.tacGiaNhieuBaiNhat(THU_VIEN_TAC_GIA_NOI_BAT, nguoiXem),
      this.repository.demDangTheoDoi(nguoiXem),
    ]);
    return {
      nhom: nhom.map((r) => ({ nhom: r.nhom, so_bai: r.so_bai })),
      tac_gia_noi_bat: tacGia.map((r) => ({
        id: r.id.toString(),
        ho_ten: r.ho_ten,
        avatar_url: r.avatar_url,
        so_bai: r.so_bai,
        so_nguoi_theo_doi: r.so_nguoi_theo_doi,
        dang_theo_doi: r.dang_theo_doi,
      })),
      so_dang_theo_doi: soDangTheoDoi,
    };
  }

  async tim(user: ResolvedWebUser, q: string): Promise<BaiItemDto[]> {
    await this.access.assertCoQuyenDoc(user);
    const rows = await this.repository.tim(escapeLike(q), THU_VIEN_SEARCH_LIMIT);
    return Promise.all(rows.map((row) => this.toItem(row)));
  }

  async getTacGia(user: ResolvedWebUser, tacGiaId: bigint, cursor: string | undefined): Promise<TacGiaPageDto> {
    await this.access.assertCoQuyenDoc(user);
    const tacGia = await this.repository.findTacGia(tacGiaId, BigInt(user.userId));
    if (tacGia === null) throw notFound("Không tìm thấy tác giả.");
    const page = await this.listPage({ tacGiaId, cursor: cursor === undefined ? undefined : decodeBaiCursor(cursor) });
    return {
      tac_gia: {
        id: tacGia.id.toString(),
        ho_ten: tacGia.ho_ten,
        avatar_url: tacGia.avatar_url,
        gioi_thieu_ngan: tacGia.gioi_thieu_ngan,
      },
      so_nguoi_theo_doi: tacGia.so_nguoi_theo_doi,
      da_theo_doi: tacGia.da_theo_doi,
      bai: page.items,
      next_cursor: page.next_cursor,
    };
  }

  async listSach(user: ResolvedWebUser): Promise<SachItemDto[]> {
    await this.access.assertCoQuyenDoc(user);
    const rows = await this.repository.listSach();
    return Promise.all(rows.map((row) => this.toSachItem(row)));
  }

  async getSach(user: ResolvedWebUser, id: bigint): Promise<SachDetailDto> {
    await this.access.assertCoQuyenDoc(user);
    const row = await this.repository.findSach(id);
    if (row === null) throw notFound("Không tìm thấy sách.");
    return {
      ...(await this.toSachItem(row)),
      tom_tat_md: row.tom_tat_md,
      vi_sao_nen_doc: row.vi_sao_nen_doc,
      quyen_phat_hanh: row.quyen_phat_hanh,
    };
  }

  /** Ghi audit `web.thu_vien.sach_tai` TRƯỚC khi trả link; link ký mới mỗi lần, sống 5 phút, `attachment`. */
  async taiSach(user: ResolvedWebUser, id: bigint, auditContext: AuditContext): Promise<SachTaiDto> {
    await this.access.assertCoQuyenDoc(user);
    const file = await this.repository.findSachFile(id);
    if (file === null) throw notFound("Sách này chưa có file để tải.");
    const extension = SACH_EXTENSION[file.file_mime] ?? "bin";
    await this.prisma.$transaction(async (tx) => {
      await this.audit.write(tx, {
        actorId: auditContext.actorId,
        kenh: auditContext.kenh,
        action: "web.thu_vien.sach_tai",
        resourceType: "thu_vien_sach",
        resourceId: id,
        beforeState: null,
        afterState: { file_mime: file.file_mime },
        reason: null,
        ipAddress: auditContext.ipAddress,
        userAgent: auditContext.userAgent,
      });
    });
    const url = await this.storage.signDownloadUrl(file.file_key, THU_VIEN_URL_TTL_SECONDS, {
      contentType: file.file_mime,
      contentDisposition: `attachment; filename="sach-${id.toString()}.${extension}"`,
    });
    return { url, het_han_sau_giay: THU_VIEN_URL_TTL_SECONDS };
  }

  private async listPage(filter: { nhom?: string; tacGiaId?: bigint; cursor?: BaiCursor; dangTheoDoiBoi?: bigint }): Promise<BaiListDto> {
    const rows = await this.repository.listBai(filter, THU_VIEN_PAGE_SIZE + 1);
    const page = rows.slice(0, THU_VIEN_PAGE_SIZE);
    const last = page[page.length - 1];
    const hasMore = rows.length > THU_VIEN_PAGE_SIZE && last !== undefined;
    return {
      items: await Promise.all(page.map((row) => this.toItem(row))),
      next_cursor: hasMore ? encodeBaiCursor({ ghim: last.ghim, dangLucMicro: last.dang_luc_micro, id: last.id }) : null,
    };
  }

  private sign(key: string): Promise<string> {
    return this.storage.signDownloadUrl(key, THU_VIEN_URL_TTL_SECONDS);
  }

  private async toItem(row: BaiRow): Promise<BaiItemDto> {
    return {
      slug: row.slug,
      loai: row.loai,
      tieu_de: row.tieu_de,
      phu_de: row.phu_de,
      nhom: row.nhom,
      ghim: row.ghim,
      ma_bai: row.ma_bai,
      anh_bia_url: row.anh_bia_key === null ? null : await this.sign(row.anh_bia_key),
      tac_gia: { id: row.tac_gia_id.toString(), ho_ten: row.tac_gia_ho_ten, avatar_url: row.tac_gia_avatar_url },
      dang_luc: row.dang_luc,
      so_thich: row.so_thich,
      so_binh_luan: row.so_binh_luan,
    };
  }

  private async toSachItem(row: SachRow): Promise<SachItemDto> {
    return {
      id: row.id.toString(),
      tieu_de: row.tieu_de,
      tac_gia: row.tac_gia,
      anh_bia_url: row.anh_bia_key === null ? null : await this.sign(row.anh_bia_key),
      link_chinh_thuc: row.link_chinh_thuc,
      co_file_tai: row.co_file,
    };
  }
}
