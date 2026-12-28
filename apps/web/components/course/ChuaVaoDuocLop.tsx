import { ButtonLink } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/states";
import type { MyEnrollment } from "@/lib/schemas";
import { enrollmentAccess, enrollmentStatusBadge } from "@/lib/status";

/** Ghi danh đã tìm thấy nhưng không thuộc nhóm "vào được" ⇒ trang trong lớp không được gọi API lớp. */
export function khongVaoDuocLop(enrollment: MyEnrollment): boolean {
  return enrollmentAccess(enrollment.status) !== "vao_duoc";
}

/** Thay thân mọi trang trong lớp khi `khongVaoDuocLop`: nói rõ trạng thái ghi danh, đường về `/lop-cua-toi`. */
export function ChuaVaoDuocLop({ enrollment, className }: { enrollment: MyEnrollment; className: string }) {
  return (
    <main className={className}>
      <Card>
        <CardBody>
          <EmptyState
            title={enrollment.cohort.title}
            description={`Ghi danh lớp này: ${enrollmentStatusBadge(enrollment.status).label}.`}
            action={<ButtonLink href="/lop-cua-toi">Về Lớp của tôi</ButtonLink>}
          />
        </CardBody>
      </Card>
    </main>
  );
}
