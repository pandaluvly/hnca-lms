import { deriveTenGoi } from "@hnca/assistant";
import { toAssistantLearner } from "./assistant-learner";

describe("deriveTenGoi dùng chung", () => {
  it("api nhập hàm tên gọi từ @hnca/assistant/copy", () => {
    expect(deriveTenGoi("Nguyễn Văn Khang")).toBe("Khang");
  });
});

describe("toAssistantLearner", () => {
  it("chỉ nhận anh | chi, giá trị khác hoặc thiếu hồ sơ là null", () => {
    expect(toAssistantLearner({ hoTen: "A B", danhXung: "anh" })).toEqual({ danhXung: "anh", tenGoi: "B" });
    expect(toAssistantLearner({ hoTen: "A B", danhXung: "chi" })).toEqual({ danhXung: "chi", tenGoi: "B" });
    expect(toAssistantLearner({ hoTen: "A B", danhXung: "em" })).toEqual({ danhXung: null, tenGoi: "B" });
    expect(toAssistantLearner(null)).toEqual({ danhXung: null, tenGoi: null });
  });
});
