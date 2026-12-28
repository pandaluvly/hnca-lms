/**
 * `notificationTargetPath` (DR D7, Plan B Task 5 Direction: "ánh xạ type → đường dẫn ở một hàm
 * thuần"). Bảng CẢ HAI trường hợp trả `null` mô tả trong docstring: `type` lạ, và `type` đã biết
 * nhưng `data_json` thiếu trường.
 *
 * Bảng ID GIẢ MẠO/SAI HÌNH (review remediation B-T5-rem, finding "Important" — `idLike` bản đầu
 * chỉ đòi chuỗi không rỗng, lọt số âm/thập phân/dạng khoa học và chuỗi bất kỳ) nằm RIÊNG bên dưới,
 * vì chúng canh MỘT chốt khác — hình dạng id, không phải sự có mặt của field.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { notificationTargetPath } from "./notification-target.js";

const BANG: [string, string, unknown, string | null][] = [
  [
    "session_rescheduled đủ trường (số) → đường dẫn buổi",
    "session_rescheduled",
    { cohort_id: 12, cohort_session_id: 90 },
    "/lop-cua-toi/12/buoi/90",
  ],
  [
    "session_rescheduled đủ trường (chuỗi) → đường dẫn buổi",
    "session_rescheduled",
    { cohort_id: "12", cohort_session_id: "90" },
    "/lop-cua-toi/12/buoi/90",
  ],
  ["session_rescheduled thiếu cohort_id → null", "session_rescheduled", { cohort_session_id: 90 }, null],
  ["session_rescheduled thiếu cohort_session_id → null", "session_rescheduled", { cohort_id: 12 }, null],
  ["session_rescheduled cohort_id rỗng → null (không dựng URL hỏng)", "session_rescheduled", { cohort_id: "", cohort_session_id: 90 }, null],
  // D16 (DR §7, Plan F task 2, remediation F-INT-REM) — đổi địa điểm buổi phát
  // session.location_changed, worker ghi CÙNG hình payload {cohort_id, cohort_session_id} như
  // session_rescheduled ngay từ đầu. Bảng đủ trường + thiếu từng nửa, cùng khuôn với
  // session_rescheduled ở trên (review bar: "A AND B cần fixture tách riêng từng nửa").
  [
    "session_location_changed đủ trường (số) → đường dẫn buổi",
    "session_location_changed",
    { cohort_id: 12, cohort_session_id: 90 },
    "/lop-cua-toi/12/buoi/90",
  ],
  [
    "session_location_changed đủ trường (chuỗi) → đường dẫn buổi",
    "session_location_changed",
    { cohort_id: "12", cohort_session_id: "90" },
    "/lop-cua-toi/12/buoi/90",
  ],
  ["session_location_changed thiếu cohort_id → null", "session_location_changed", { cohort_session_id: 90 }, null],
  ["session_location_changed thiếu cohort_session_id → null", "session_location_changed", { cohort_id: 12 }, null],
  [
    "session_location_changed cohort_id rỗng → null (không dựng URL hỏng)",
    "session_location_changed",
    { cohort_id: "", cohort_session_id: 90 },
    null,
  ],
  // Mục Tài liệu (DC pr3 N6).
  ["thu_vien_bai_duyet có slug → trang đọc", "thu_vien_bai_duyet", { bai_id: "7", slug: "bai-viet-mau" }, "/tai-lieu/bai-viet-mau"],
  ["thu_vien_bai_moi có slug → trang đọc", "thu_vien_bai_moi", { bai_id: "7", slug: "bai-viet-mau" }, "/tai-lieu/bai-viet-mau"],
  ["thu_vien_binh_luan có slug → trang đọc, khối bình luận", "thu_vien_binh_luan", { bai_id: "7", slug: "bai-viet-mau", so_binh_luan: 3 }, "/tai-lieu/bai-viet-mau#binh-luan"],
  ["thu_vien_bai_can_sua → Bài của tôi", "thu_vien_bai_can_sua", { bai_id: "7", slug: "bai-viet-mau" }, "/tai-lieu/cua-toi"],
  ["thu_vien_bai_go → Bài của tôi", "thu_vien_bai_go", { bai_id: "7", slug: "bai-viet-mau" }, "/tai-lieu/cua-toi"],
  ["thu_vien_bai_can_sua không cần data_json → Bài của tôi", "thu_vien_bai_can_sua", null, "/tai-lieu/cua-toi"],
  ["thu_vien_bai_go không cần data_json → Bài của tôi", "thu_vien_bai_go", undefined, "/tai-lieu/cua-toi"],
  ["thu_vien_bai_duyet thiếu slug → null", "thu_vien_bai_duyet", { bai_id: "7" }, null],
  ["thu_vien_bai_moi data_json không phải object → null", "thu_vien_bai_moi", null, null],
  ["thu_vien_binh_luan slug sai hình (../x) → null", "thu_vien_binh_luan", { slug: "../x" }, null],
  ["thu_vien_binh_luan slug có chữ hoa → null", "thu_vien_binh_luan", { slug: "Bai-Viet" }, null],
  ["thu_vien_bai_duyet slug có dấu # hoặc ? → null", "thu_vien_bai_duyet", { slug: "bai?x=1#y" }, null],
  ["thu_vien_bai_moi slug gạch đầu → null", "thu_vien_bai_moi", { slug: "-bai" }, null],
  ["thu_vien_bai_moi slug là số → null", "thu_vien_bai_moi", { slug: 7 }, null],
  ["thu_vien_bai_duyet slug dài hơn 200 ký tự → null", "thu_vien_bai_duyet", { slug: "a".repeat(201) }, null],
  // D14 (DR §7, Plan C task 6) — worker nay ghi thêm cohort_id/cohort_session_id cho
  // submission_reviewed, cùng hình id với session_rescheduled.
  [
    "submission_reviewed đủ trường (số) → đường dẫn buổi",
    "submission_reviewed",
    { submission_id: 501, cohort_id: 12, cohort_session_id: 90 },
    "/lop-cua-toi/12/buoi/90",
  ],
  [
    "submission_reviewed đủ trường (chuỗi) → đường dẫn buổi",
    "submission_reviewed",
    { submission_id: "501", cohort_id: "12", cohort_session_id: "90" },
    "/lop-cua-toi/12/buoi/90",
  ],
  // Thông báo CŨ (ghi trước khi worker đổi, Plan C task 5) — chỉ có submission_id, không đủ dựng
  // đường dẫn buổi. Ca thật, không phải lỗi — xem docstring `notification-target.ts`.
  ["submission_reviewed — payload chỉ có submission_id (thông báo cũ) → null", "submission_reviewed", { submission_id: 88 }, null],
  ["submission_reviewed thiếu cohort_id → null", "submission_reviewed", { submission_id: 88, cohort_session_id: 90 }, null],
  ["submission_reviewed thiếu cohort_session_id → null", "submission_reviewed", { submission_id: 88, cohort_id: 12 }, null],
  ["submission_created (dành cho mentor, không có màn ở web này) → null", "submission_created", { submission_id: "s1" }, null],
  ["escalation_answered (chưa có màn hỗ trợ) → null", "escalation_answered", { ticket_id: 7 }, null],
  ["escalation_assigned (chưa có màn hỗ trợ) → null", "escalation_assigned", { ticket_id: 7 }, null],
  // `data_json` CỐ Ý mang đúng hình `{cohort_id, cohort_session_id}` của `session_rescheduled` — canh
  // bug thật có thể xảy ra: một bản bỏ `switch(type)` mà chỉ đoán đường dẫn dựa vào FIELD có sẵn,
  // không kiểm `type` trước. Fixture thiếu hai field này sẽ để bug đó lọt qua (idLike trả null vì
  // thiếu field, không phải vì gate `type` hoạt động đúng) — ĐÃ ĐO: mutation gỡ `switch` vẫn xanh
  // với `{ bat_ky: "gi" }`, chỉ đỏ đúng với fixture này.
  ["type lạ hoàn toàn nhưng data_json TRÙNG HÌNH session_rescheduled → vẫn null (gate theo type, không theo field có sẵn)", "mot_loai_chua_tung_thay", { cohort_id: 12, cohort_session_id: 90 }, null],
  ["data_json null → null", "session_rescheduled", null, null],
  ["data_json không phải object → null", "session_rescheduled", "chuoi-la", null],
];

for (const [ten, type, dataJson, expected] of BANG) {
  test(`notificationTargetPath: ${ten}`, () => {
    assert.equal(notificationTargetPath(type, dataJson), expected);
  });
}

// ── ID giả mạo/sai hình — `session_rescheduled` là type DUY NHẤT dựng được đường dẫn, nên đây là
// nơi DUY NHẤT cần canh hình id. Mỗi dòng: `cohort_id` giữ nguyên hợp lệ (12), chỉ `cohort_session_id`
// đổi — cô lập ĐÚNG MỘT biến, cùng luật "hai nửa điều kiện A AND B cần fixture tách riêng từng nửa"
// (review bar chung của run này).
const ID_BANG: [string, unknown, string | null][] = [
  ["số nguyên dương hợp lệ", 90, "/lop-cua-toi/12/buoi/90"],
  ["chuỗi số nguyên dương hợp lệ", "90", "/lop-cua-toi/12/buoi/90"],
  ["số ÂM → null", -90, null],
  ["chuỗi số ÂM → null", "-90", null],
  ["số 0 → null (id DB bắt đầu từ 1, GENERATED ALWAYS AS IDENTITY)", 0, null],
  ["chuỗi '0' → null", "0", null],
  ["số THẬP PHÂN → null", 90.5, null],
  ["chuỗi thập phân → null", "90.5", null],
  ["chuỗi dạng khoa học '1e3' → null (không phải hình id thật)", "1e3", null],
  ["chuỗi '../x' → null (không dựng đường dẫn thoát khỏi segment)", "../x", null],
  ["chuỗi '7?x' → null (không cho chèn query string giả)", "7?x", null],
  ["chuỗi có số 0 đứng đầu '090' → null (không phải hình id thật, DB không sinh id kiểu này)", "090", null],
  ["chuỗi khoảng trắng bọc quanh số ' 90 ' → null (không tự trim, đúng hình hay không thì thôi)", " 90 ", null],
  ["NaN → null", Number.NaN, null],
  ["Infinity → null", Number.POSITIVE_INFINITY, null],
  ["boolean → null", true, null],
  ["mảng → null", [90], null],
];

for (const [ten, cohortSessionId, expected] of ID_BANG) {
  test(`notificationTargetPath: session_rescheduled, cohort_session_id ${ten}`, () => {
    assert.equal(
      notificationTargetPath("session_rescheduled", { cohort_id: 12, cohort_session_id: cohortSessionId }),
      expected,
    );
  });
}
