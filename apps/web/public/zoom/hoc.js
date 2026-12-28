// Trang vào học: học viên (hoặc trợ giảng/kỹ thuật viên với ?vai=nhan-su) vào phòng Zoom bằng Meeting SDK với quyền
// người tham gia, dùng token riêng lấy từ API. Trang tĩnh, không thuộc Next: nạp bản UMD + React 18 đi kèm SDK tự host
// ở /zoom/sdk/. Mọi bí mật (tk, chữ ký, mật khẩu phòng) chỉ nằm trong biến của hàm đang chạy: không lưu vào bộ nhớ của
// trình duyệt, không ghi log. Trang chỉ gọi API bằng POST có đăng nhập khi người dùng mở nó trong trình duyệt thật; bot
// xem trước link chỉ tải file tĩnh này nên không lấy được gì.
(function () {
  "use strict";

  var LEARNER_PATH = function (id) { return "/v1/me/cohort-sessions/" + id + "/join-token"; };
  var STAFF_PATH = function (id) { return "/v1/cohort-sessions/" + id + "/staff-join-token"; };
  var LEARNER_LEAVE = "/lop-cua-toi";
  var STAFF_LEAVE = "/giang-vien";
  var STAFF_ROLE_PARAM = "nhan-su";
  var STAFF_BACK_LABEL = "Về trang giảng viên";

  var MESSAGES = {
    unauthorized: "Phiên đăng nhập đã hết. Anh/chị đăng nhập lại rồi mở lại buổi học.",
    notEnrolled: "Tài khoản này chưa được ghi danh vào buổi học này, hoặc ghi danh đang tạm khoá. Anh/chị liên hệ bộ phận hỗ trợ của lớp.",
    notAssigned: "Anh/chị không được phân công trợ giảng hoặc kỹ thuật viên của buổi này.",
    staffNotAssigned: "Anh/chị không được phân công trợ giảng hoặc kỹ thuật viên của buổi này. Giảng viên chính vào phòng bằng nút Bắt đầu dạy ở trang giảng viên.",
    notFound: "Không tìm thấy buổi học này.",
    outsideWindow: "Chưa đến giờ mở phòng hoặc buổi đã kết thúc. Phòng mở khi lớp mở buổi học và đóng sau giờ kết thúc khoảng 30 phút.",
    outsideWindowStaff: "Chưa đến giờ mở phòng hoặc buổi đã kết thúc. Phòng mở trước giờ học 30 phút.",
    notReady: "Buổi này chưa có phòng Zoom do hệ thống tạo. Anh/chị dùng link vào lớp ở trang buổi học hoặc liên hệ hỗ trợ.",
    registrantNotReady: "Chưa có link vào lớp riêng cho anh/chị ở buổi này (ví dụ buổi học bù, hoặc hệ thống đang tạo). Anh/chị thử lại sau ít phút hoặc liên hệ hỗ trợ.",
    unavailable: "Zoom tạm thời chưa sẵn sàng. Anh/chị thử lại sau ít phút.",
    network: "Không kết nối được máy chủ. Anh/chị kiểm tra mạng rồi thử lại.",
    generic: "Có lỗi khi chuẩn bị phòng. Anh/chị thử lại; nếu vẫn lỗi, báo bộ phận hỗ trợ.",
    badLink: "Đường dẫn buổi học không đúng. Anh/chị mở buổi học từ trang buổi học trong ứng dụng.",
    notIsolated: "Trình duyệt chưa bật chế độ an toàn cần cho Zoom. Anh/chị mở buổi học từ trang buổi học trong ứng dụng, không mở từ dấu trang cũ.",
    sdkMissing: "Không nạp được Zoom. Anh/chị tải lại trang.",
    joinFailed: "Không vào được phòng Zoom. Anh/chị thử lại hoặc dùng nút Mở bằng app Zoom ở trang buổi học.",
    zaloBrowser: "Zalo không mở được phòng học trên web.",
    zaloHint: "Anh/chị bấm dấu ba chấm ở góc màn hình rồi chọn Mở bằng trình duyệt, hoặc quay lại trang buổi học và bấm Mở bằng app Zoom.",
    preparing: "Đang chuẩn bị phòng…",
    joining: "Đang vào phòng…",
    staffWaiting: "Nếu thấy màn hình chờ, giảng viên chính sẽ cho anh/chị vào phòng.",
    learnerWaiting: "Nếu thấy màn hình chờ, giảng viên sẽ cho anh/chị vào phòng.",
  };

  /** Trình duyệt trong ứng dụng Zalo: không chạy được SDK (mic/camera, cách ly), nên không thử vào phòng. */
  function isZaloInApp(userAgent) {
    return /Zalo/i.test(userAgent || "");
  }

  /** Chữ báo lỗi cho một phản hồi API (status 0 = không tới được máy chủ). */
  function messageForResponse(status, code, staff) {
    if (status === 0) return MESSAGES.network;
    if (status === 401) return MESSAGES.unauthorized;
    if (status === 403) {
      if (code === "NOT_ENROLLED") return MESSAGES.notEnrolled;
      if (code === "NOT_ASSIGNED") return staff ? MESSAGES.staffNotAssigned : MESSAGES.notAssigned;
      return staff ? MESSAGES.notAssigned : MESSAGES.notEnrolled;
    }
    if (status === 404) return MESSAGES.notFound;
    if (status === 409 && code === "ZOOM_OUTSIDE_WINDOW") return staff ? MESSAGES.outsideWindowStaff : MESSAGES.outsideWindow;
    if (status === 409 && code === "ZOOM_MEETING_NOT_READY") return MESSAGES.notReady;
    if (status === 409 && code === "ZOOM_REGISTRANT_NOT_READY") return MESSAGES.registrantNotReady;
    if (status === 503) return MESSAGES.unavailable;
    return MESSAGES.generic;
  }

  /** Mã buổi từ `?buoi=<số>`; sai dạng thì `null`. */
  function sessionIdFromSearch(search) {
    var value = new URLSearchParams(search).get("buoi");
    return value !== null && /^[1-9][0-9]{0,17}$/.test(value) ? value : null;
  }

  /** `?vai=nhan-su`: trợ giảng/kỹ thuật viên vào bằng token nhân sự. */
  function isStaffEntry(search) {
    return new URLSearchParams(search).get("vai") === STAFF_ROLE_PARAM;
  }

  async function callApi(fetchFn, method, path) {
    var response;
    try {
      response = await fetchFn(path, { method: method, headers: { Accept: "application/json" }, cache: "no-store", credentials: "same-origin" });
    } catch {
      return { ok: false, status: 0, code: null, data: null };
    }
    var body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    if (response.ok && body && body.success === true) return { ok: true, status: response.status, code: null, data: body.data };
    var code = body && body.error && typeof body.error.code === "string" ? body.error.code : null;
    return { ok: false, status: response.status, code: code, data: null };
  }

  function setStatus(doc, text, isError) {
    var status = doc.getElementById("status");
    status.textContent = text;
    status.className = isError ? "error" : "";
  }

  /** Tham số `ZoomMtg.join`: người tham gia (không ZAK). Nhân sự mang thêm `customerKey` do server cấp. */
  function joinArguments(grant, staff) {
    var args = {
      sdkKey: grant.sdkKey,
      signature: grant.signature,
      meetingNumber: grant.meetingNumber,
      passWord: grant.password,
      userName: grant.userName,
      userEmail: grant.userEmail || "",
      tk: grant.tk,
    };
    if (staff && grant.customerKey) args.customerKey = grant.customerKey;
    return args;
  }

  function joinZoom(env, grant, staff) {
    var zoomMtg = env.ZoomMtg;
    var doc = env.document;
    if (!zoomMtg) {
      setStatus(doc, MESSAGES.sdkMissing, true);
      return;
    }
    setStatus(doc, MESSAGES.joining, false);
    zoomMtg.setZoomJSLib("/zoom/sdk/lib", "/av");
    zoomMtg.preLoadWasm();
    zoomMtg.prepareWebSDK();
    var fail = function () {
      setStatus(doc, MESSAGES.joinFailed, true);
      doc.getElementById("retry").hidden = false;
    };
    zoomMtg.init({
      leaveUrl: staff ? STAFF_LEAVE : LEARNER_LEAVE,
      patchJsMedia: true,
      success: function () {
        var args = joinArguments(grant, staff);
        args.success = function () {
          setStatus(doc, "", false);
          doc.getElementById("zoom-hoc-root").classList.add("in-meeting");
        };
        args.error = fail;
        zoomMtg.join(args);
      },
      error: fail,
    });
  }

  async function begin(env) {
    var doc = env.document;
    doc.getElementById("retry").hidden = true;
    setStatus(doc, MESSAGES.preparing, false);
    var path = env.staff ? STAFF_PATH(env.sessionId) : LEARNER_PATH(env.sessionId);
    var result = await callApi(env.fetch, "POST", path);
    if (!result.ok) {
      setStatus(doc, messageForResponse(result.status, result.code, env.staff), true);
      if (result.status === 401) doc.getElementById("login-link").hidden = false;
      else if (result.status === 0 || result.status === 503) doc.getElementById("retry").hidden = false;
      return;
    }
    joinZoom(env, result.data, env.staff);
  }

  /** Dựng trang cho một buổi. `env` tiêm được để test: `document`, `fetch`, `ZoomMtg`, `location`, `isolated`, `userAgent`. */
  function start(env) {
    var doc = env.document;
    var sessionId = sessionIdFromSearch(env.location.search);
    var staff = isStaffEntry(env.location.search);
    if (staff) {
      var back = doc.getElementById("back-link");
      back.setAttribute("href", STAFF_LEAVE);
      back.textContent = STAFF_BACK_LABEL;
    }
    if (sessionId === null) {
      setStatus(doc, MESSAGES.badLink, true);
      return;
    }
    if (isZaloInApp(env.userAgent)) {
      setStatus(doc, MESSAGES.zaloBrowser, true);
      doc.getElementById("hint").textContent = MESSAGES.zaloHint;
      return;
    }
    if (!env.isolated) doc.getElementById("notice").textContent = MESSAGES.notIsolated;
    doc.getElementById("hint").textContent = staff ? MESSAGES.staffWaiting : MESSAGES.learnerWaiting;
    env.sessionId = sessionId;
    env.staff = staff;
    doc.getElementById("retry").addEventListener("click", function () {
      begin(env);
    });
    return begin(env);
  }

  var api = {
    isZaloInApp: isZaloInApp,
    messageForResponse: messageForResponse,
    sessionIdFromSearch: sessionIdFromSearch,
    isStaffEntry: isStaffEntry,
    joinArguments: joinArguments,
    start: start,
  };
  globalThis.HncaZoomHoc = api;

  if (!globalThis.HNCA_ZOOM_HOC_MANUAL_START) {
    start({
      document: globalThis.document,
      fetch: globalThis.fetch.bind(globalThis),
      ZoomMtg: globalThis.ZoomMtg,
      location: globalThis.location,
      isolated: globalThis.crossOriginIsolated === true,
      userAgent: globalThis.navigator ? globalThis.navigator.userAgent : "",
    });
  }
})();
