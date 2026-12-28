// Trang dạy: giảng viên vào phòng Zoom bằng quyền host (ZAK), xem ai đang trong phòng, lấy host key dự phòng.
// Trang tĩnh, không thuộc Next: nạp bản UMD + React 18 đi kèm SDK tự host ở /zoom/sdk/. Mọi bí mật (ZAK, chữ ký,
// mật khẩu phòng, host key) chỉ nằm trong biến của hàm đang chạy: không lưu vào bộ nhớ của trình duyệt, không ghi log.
// Tên người trong phòng là chữ do người ngoài đặt: chỉ đưa vào trang bằng textContent.
(function () {
  "use strict";

  var POLL_MS = 30000;
  var COHOST_POLL_MS = 10000;
  var COHOST_RATE_LIMIT_MS = 2100;
  var COHOST_MAX_ATTEMPTS = 3;
  var API_ROOT = "/v1/cohort-sessions/";
  var LEAVE_PATH = "/giang-vien";

  var MESSAGES = {
    unauthorized: "Phiên đăng nhập đã hết. Anh/chị đăng nhập lại rồi mở lại buổi dạy.",
    forbidden: "Tài khoản đang đăng nhập không phụ trách buổi này. Chỉ giảng viên chính của buổi hoặc quản trị viên vào phòng với quyền host được. Nếu anh/chị dùng nhầm tài khoản, đăng nhập lại bằng tài khoản đúng.",
    loginAgain: "Đăng nhập lại",
    loginOther: "Đăng nhập tài khoản khác",
    leadOnly: "Chỉ giảng viên chính của buổi bắt đầu dạy bằng quyền host. Trợ giảng và kỹ thuật viên vào phòng bằng nút Vào phòng hỗ trợ ở trang giảng viên.",
    notFound: "Không tìm thấy buổi học này.",
    outsideWindow: "Chưa đến giờ mở phòng hoặc buổi đã kết thúc. Phòng mở trước giờ học 30 phút.",
    notReady: "Buổi này chưa có phòng Zoom do hệ thống tạo. Anh/chị liên hệ quản trị viên.",
    unavailable: "Zoom tạm thời chưa sẵn sàng. Anh/chị thử lại sau ít phút.",
    network: "Không kết nối được máy chủ. Anh/chị kiểm tra mạng rồi thử lại.",
    generic: "Có lỗi khi chuẩn bị phòng. Anh/chị thử lại; nếu vẫn lỗi, báo quản trị viên.",
    badLink: "Đường dẫn buổi dạy không đúng. Anh/chị mở buổi dạy từ trang giảng viên.",
    notIsolated: "Trình duyệt chưa bật chế độ an toàn cần cho Zoom. Anh/chị mở buổi dạy từ trang giảng viên, không mở từ dấu trang cũ.",
    sdkMissing: "Không nạp được Zoom. Anh/chị tải lại trang.",
    joinFailed: "Không vào được phòng Zoom. Anh/chị thử lại.",
    preparing: "Đang chuẩn bị phòng…",
    joining: "Đang vào phòng…",
    hostKeyHint: "Nếu mở bằng app Zoom: Participants → Claim host, rồi nhập host key.",
    cohostNote: "Trợ giảng và kỹ thuật viên của buổi được nâng đồng chủ trì tự động khi vào phòng. Họ nằm ở phòng chờ cho tới khi anh/chị cho vào.",
    cohostWaiting: "Chưa vào phòng",
    cohostPromoted: "Đã là đồng chủ trì",
    cohostMatched: "Đang trong phòng, chưa là đồng chủ trì",
    cohostAmbiguous: "Có hơn một người mang cùng mã nhận diện nên không tự nâng. Nâng tay: Participants → More → Make Co-Host.",
    cohostUnrecognized: "Đang trong phòng nhưng Zoom không cho nhận ra người này. Nâng tay: Participants → More → Make Co-Host.",
    cohostFailed: "Chưa nâng được. Thử lại bằng nút, hoặc nâng tay trong Zoom.",
    cohostButton: "Cho làm đồng chủ trì",
    cohostRole: { assistant: "Trợ giảng", technician: "Kỹ thuật viên" },
  };

  /** Chữ báo lỗi cho một phản hồi API (status 0 = không tới được máy chủ). */
  function messageForResponse(status, code) {
    if (status === 0) return MESSAGES.network;
    if (status === 401) return MESSAGES.unauthorized;
    if (status === 403 && code === "ZOOM_HOST_LEAD_ONLY") return MESSAGES.leadOnly;
    if (status === 403) return MESSAGES.forbidden;
    if (status === 404) return MESSAGES.notFound;
    if (status === 409 && code === "ZOOM_OUTSIDE_WINDOW") return MESSAGES.outsideWindow;
    if (status === 409 && code === "ZOOM_MEETING_NOT_READY") return MESSAGES.notReady;
    if (status === 503) return MESSAGES.unavailable;
    return MESSAGES.generic;
  }

  /** Mã buổi từ `?buoi=<số>`; sai dạng thì `null`. */
  function sessionIdFromSearch(search) {
    var value = new URLSearchParams(search).get("buoi");
    return value !== null && /^[1-9][0-9]{0,17}$/.test(value) ? value : null;
  }

  async function callApi(fetchFn, method, path) {
    var response;
    try {
      response = await fetchFn(path, { method: method, headers: { Accept: "application/json" }, cache: "no-store" });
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

  function addItem(list, name, joinedAt, inRoom) {
    var item = list.ownerDocument.createElement("li");
    var label = list.ownerDocument.createElement("span");
    label.textContent = name;
    item.appendChild(label);
    var state = list.ownerDocument.createElement("small");
    state.textContent = inRoom ? " · đang trong phòng" : " · đã rời";
    state.className = inRoom ? "in-room" : "left-room";
    item.appendChild(state);
    if (joinedAt) item.setAttribute("data-joined-at", joinedAt);
    list.appendChild(item);
  }

  /** Vẽ danh sách đang trong phòng; đã khớp ghi danh trước, nhân sự và người chưa khớp nằm nhóm riêng. */
  function renderPresence(doc, data) {
    var count = doc.getElementById("presence-count");
    var matched = doc.getElementById("presence-matched");
    var unmatched = doc.getElementById("presence-unmatched");
    var unmatchedBlock = doc.getElementById("presence-unmatched-block");
    var staffList = doc.getElementById("presence-staff");
    var staffBlock = doc.getElementById("presence-staff-block");
    var staff = Array.isArray(data.staff) ? data.staff : [];
    count.textContent = String(data.inRoomCount);
    matched.textContent = "";
    unmatched.textContent = "";
    staffList.textContent = "";
    data.participants.forEach(function (p) {
      addItem(matched, p.hoTen, p.firstJoinAt, p.inRoom);
    });
    staff.forEach(function (p) {
      addItem(staffList, p.hoTen + " (" + (MESSAGES.cohostRole[p.role] || "Nhân sự") + ")", p.firstJoinAt, p.inRoom);
    });
    staffBlock.hidden = staff.length === 0;
    data.unmatched.forEach(function (p) {
      addItem(unmatched, p.displayName || "(không có tên)", p.firstJoinAt, p.inRoom);
    });
    unmatchedBlock.hidden = data.unmatched.length === 0;
  }

  function setStatus(doc, text, isError) {
    var status = doc.getElementById("status");
    status.textContent = text;
    status.className = isError ? "error" : "";
  }

  async function refreshPresence(env) {
    var result = await callApi(env.fetch, "GET", API_ROOT + env.sessionId + "/presence");
    if (result.ok) {
      renderPresence(env.document, result.data);
      env.staffPresence = Array.isArray(result.data.staff) ? result.data.staff : [];
    }
  }

  /** Mã nhận diện của một người trong phòng (`customerKey` do SDK trả; tên trường khác nhau giữa các bản). */
  function attendeeKeys(attendee) {
    return [attendee.userKey, attendee.userIdentity, attendee.customerKey].filter(function (v) {
      return typeof v === "string" && v !== "";
    });
  }

  /** Mã người trong phòng phía Zoom, để so với `participantKey` mà server gắn với registrant của nhân sự. */
  function attendeeParticipantIds(attendee) {
    return [attendee.participantUUID, attendee.persistentID, attendee.userGuid, attendee.userGUID, attendee.userId]
      .filter(function (v) {
        return v !== undefined && v !== null && v !== "";
      })
      .map(String);
  }

  /**
   * Tìm đúng MỘT người trong phòng ứng với một nhân sự của buổi. Hai đường, đều dựa vào thứ server cấp, không bao giờ
   * dựa vào tên hiển thị hay vai: (1) `customerKey` server sinh cho nhân sự khi vào bằng web; (2) `participantKey` của
   * khoảng có mặt mà server đã gắn với registrant của CHÍNH nhân sự này (`staffPresence[].customerKey` trùng mã của
   * nhân sự), dùng khi nhân sự vào bằng app Zoom. Người đã mang mã của một nhân sự khác không bao giờ được gán cho
   * nhân sự này. Trả danh sách người khớp (độ dài 0, 1, >1).
   */
  function findCarriers(candidate, attendees, staffPresence, candidates) {
    var byKey = attendees.filter(function (a) {
      return attendeeKeys(a).indexOf(candidate.customerKey) !== -1;
    });
    if (byKey.length > 0) return byKey;
    var seen = staffPresence.filter(function (p) {
      return p.customerKey === candidate.customerKey && p.inRoom;
    });
    if (seen.length === 0) return [];
    var otherKeys = (candidates || [])
      .map(function (c) { return c.customerKey; })
      .filter(function (k) { return k !== candidate.customerKey; });
    return attendees.filter(function (a) {
      var carriesOther = attendeeKeys(a).some(function (k) { return otherKeys.indexOf(k) !== -1; });
      if (carriesOther) return false;
      var ids = attendeeParticipantIds(a);
      return seen.some(function (p) {
        return ids.indexOf(String(p.participantKey)) !== -1;
      });
    });
  }

  function makeCoHost(env, userId) {
    return new Promise(function (resolve) {
      try {
        env.ZoomMtg.makeCoHost({
          userId: userId,
          success: function () { resolve(true); },
          error: function () { resolve(false); },
        });
      } catch {
        resolve(false);
      }
    });
  }

  function renderCohost(env) {
    var doc = env.document;
    var panel = doc.getElementById("cohost-panel");
    var list = doc.getElementById("cohost-list");
    var cohost = env.cohost;
    panel.hidden = cohost.candidates.length === 0;
    doc.getElementById("cohost-note").textContent = MESSAGES.cohostNote;
    list.textContent = "";
    cohost.candidates.forEach(function (candidate) {
      var state = cohost.states[candidate.customerKey] || { kind: "waiting" };
      var item = doc.createElement("li");
      var label = doc.createElement("span");
      label.textContent = candidate.hoTen + " (" + (MESSAGES.cohostRole[candidate.role] || "Nhân sự") + ")";
      item.appendChild(label);
      var text = doc.createElement("small");
      text.textContent = " · " + (
        state.kind === "promoted" ? MESSAGES.cohostPromoted :
        state.kind === "matched" ? MESSAGES.cohostMatched :
        state.kind === "ambiguous" ? MESSAGES.cohostAmbiguous :
        state.kind === "unrecognized" ? MESSAGES.cohostUnrecognized :
        state.kind === "failed" ? MESSAGES.cohostFailed :
        MESSAGES.cohostWaiting
      );
      item.appendChild(text);
      if (state.kind === "matched" || state.kind === "failed") {
        var button = doc.createElement("button");
        button.type = "button";
        button.className = "secondary";
        button.textContent = MESSAGES.cohostButton;
        button.addEventListener("click", function () {
          promote(env, candidate, state.userId, true);
        });
        item.appendChild(button);
      }
      list.appendChild(item);
    });
  }

  async function promote(env, candidate, userId, manual) {
    var cohost = env.cohost;
    var key = candidate.customerKey;
    if (!manual && (cohost.attempts[key] || 0) >= COHOST_MAX_ATTEMPTS) return;
    cohost.attempts[key] = (cohost.attempts[key] || 0) + 1;
    var ok = await makeCoHost(env, userId);
    cohost.states[key] = ok ? { kind: "promoted", userId: userId } : { kind: "failed", userId: userId };
    renderCohost(env);
    await env.delay(COHOST_RATE_LIMIT_MS);
  }

  /** Đọc danh sách người trong phòng và nâng đồng chủ trì cho nhân sự khớp. Chạy lần lượt (Zoom giới hạn 2 giây/lệnh). */
  function reconcileCohosts(env) {
    var cohost = env.cohost;
    if (!cohost || cohost.candidates.length === 0 || cohost.busy || !env.ZoomMtg || !env.inMeeting) return Promise.resolve();
    cohost.busy = true;
    return new Promise(function (resolve) {
      var finish = function () { cohost.busy = false; resolve(); };
      try {
        env.ZoomMtg.getAttendeeslist({
          success: function (res) {
            var attendees = res && res.result && Array.isArray(res.result.attendeesList) ? res.result.attendeesList : [];
            applyAttendees(env, attendees).then(finish, finish);
          },
          error: finish,
        });
      } catch {
        finish();
      }
    });
  }

  async function applyAttendees(env, attendees) {
    var cohost = env.cohost;
    var staffPresence = env.staffPresence || [];
    for (var i = 0; i < cohost.candidates.length; i += 1) {
      var candidate = cohost.candidates[i];
      var key = candidate.customerKey;
      var carriers = findCarriers(candidate, attendees, staffPresence, cohost.candidates);
      var seenInRoom = staffPresence.some(function (p) { return p.customerKey === candidate.customerKey && p.inRoom; });
      if (carriers.length > 1) {
        cohost.states[key] = { kind: "ambiguous" };
      } else if (carriers.length === 0) {
        cohost.states[key] = seenInRoom ? { kind: "unrecognized" } : { kind: "waiting" };
      } else {
        var person = carriers[0];
        if (person.isHost || person.isCoHost) {
          cohost.states[key] = { kind: "promoted", userId: person.userId };
        } else if ((cohost.attempts[key] || 0) < COHOST_MAX_ATTEMPTS) {
          cohost.states[key] = { kind: "matched", userId: person.userId };
          renderCohost(env);
          await promote(env, candidate, person.userId, false);
        } else {
          cohost.states[key] = { kind: "failed", userId: person.userId };
        }
      }
    }
    renderCohost(env);
  }

  async function startCohost(env) {
    var result = await callApi(env.fetch, "GET", API_ROOT + env.sessionId + "/cohost-candidates");
    env.cohost = { candidates: result.ok && Array.isArray(result.data.candidates) ? result.data.candidates : [], states: {}, attempts: {}, busy: false };
    renderCohost(env);
    if (env.cohost.candidates.length === 0) return;
    var trigger = function () { reconcileCohosts(env); };
    ["onUserJoin", "onUserUpdate"].forEach(function (name) {
      try { env.ZoomMtg.inMeetingServiceListener(name, trigger); } catch { /* sự kiện không có ở bản SDK này: còn vòng quét định kỳ */ }
    });
    env.setInterval(trigger, COHOST_POLL_MS);
    trigger();
  }

  function wireHostKey(env) {
    var doc = env.document;
    var button = doc.getElementById("host-key-toggle");
    var value = doc.getElementById("host-key-value");
    var note = doc.getElementById("host-key-note");
    note.textContent = MESSAGES.hostKeyHint;
    button.addEventListener("click", async function () {
      if (!value.hidden) {
        value.textContent = "";
        value.hidden = true;
        button.textContent = "Hiện host key";
        return;
      }
      button.disabled = true;
      var result = await callApi(env.fetch, "GET", API_ROOT + env.sessionId + "/host-key");
      button.disabled = false;
      if (!result.ok) {
        value.hidden = false;
        value.textContent = messageForResponse(result.status, result.code);
        return;
      }
      value.textContent = result.data.hostKey;
      value.hidden = false;
      button.textContent = "Ẩn host key";
    });
  }

  function wireDrawer(doc) {
    var root = doc.getElementById("zoom-day-root");
    var toggle = doc.getElementById("drawer-toggle");
    toggle.addEventListener("click", function () {
      var open = root.classList.toggle("open");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    });
    var hide = doc.getElementById("drawer-hide");
    var restore = doc.getElementById("drawer-restore");
    hide.addEventListener("click", function () {
      root.hidden = true;
      restore.hidden = false;
      restore.focus();
    });
    restore.addEventListener("click", function () {
      root.hidden = false;
      restore.hidden = true;
      toggle.focus();
    });
  }

  function joinZoom(env, grant) {
    var zoomMtg = env.ZoomMtg;
    if (!zoomMtg) {
      setStatus(env.document, MESSAGES.sdkMissing, true);
      return;
    }
    setStatus(env.document, MESSAGES.joining, false);
    zoomMtg.setZoomJSLib("/zoom/sdk/lib", "/av");
    zoomMtg.preLoadWasm();
    zoomMtg.prepareWebSDK();
    var fail = function () {
      setStatus(env.document, MESSAGES.joinFailed, true);
      env.document.getElementById("retry").hidden = false;
    };
    zoomMtg.init({
      leaveUrl: LEAVE_PATH,
      patchJsMedia: true,
      success: function () {
        zoomMtg.join({
          sdkKey: grant.sdkKey,
          signature: grant.signature,
          meetingNumber: grant.meetingNumber,
          passWord: grant.password,
          userName: grant.userName,
          userEmail: grant.userEmail || "",
          zak: grant.zak,
          success: function () {
            setStatus(env.document, "", false);
            env.document.getElementById("zoom-day-root").classList.add("in-meeting");
            env.inMeeting = true;
            startCohost(env);
          },
          error: fail,
        });
      },
      error: fail,
    });
  }

  /** Báo lỗi host-token và chọn nút phù hợp: đăng nhập lại/đổi tài khoản khi lỗi do tài khoản, thử lại khi lỗi tạm thời. */
  function showTokenFailure(doc, result) {
    setStatus(doc, messageForResponse(result.status, result.code), true);
    var login = doc.getElementById("login-link");
    if (result.status === 401) {
      login.textContent = MESSAGES.loginAgain;
      login.hidden = false;
    } else if (result.status === 403 && result.code !== "ZOOM_HOST_LEAD_ONLY") {
      login.textContent = MESSAGES.loginOther;
      login.hidden = false;
    } else if (result.status === 0 || result.status === 503) {
      doc.getElementById("retry").hidden = false;
    }
  }

  /** Chỉ sau khi server cấp quyền host mới hiện danh sách trong phòng và host key, và mới bắt đầu hỏi presence. */
  function showHostPanels(env) {
    if (env.hostPanelsShown) return;
    env.hostPanelsShown = true;
    env.document.getElementById("presence-panel").hidden = false;
    env.document.getElementById("hostkey-panel").hidden = false;
    refreshPresence(env);
    env.setInterval(function () {
      refreshPresence(env);
    }, POLL_MS);
  }

  async function begin(env) {
    var doc = env.document;
    doc.getElementById("retry").hidden = true;
    setStatus(doc, MESSAGES.preparing, false);
    var result = await callApi(env.fetch, "POST", API_ROOT + env.sessionId + "/host-token");
    if (!result.ok) {
      showTokenFailure(doc, result);
      return;
    }
    showHostPanels(env);
    joinZoom(env, result.data);
  }

  /** Dựng trang cho một buổi. `env` tiêm được để test: `document`, `fetch`, `ZoomMtg`, `location`, `isolated`. */
  function start(env) {
    var doc = env.document;
    var sessionId = sessionIdFromSearch(env.location.search);
    if (sessionId === null) {
      setStatus(doc, MESSAGES.badLink, true);
      return;
    }
    if (!env.isolated) doc.getElementById("notice").textContent = MESSAGES.notIsolated;
    env.sessionId = sessionId;
    doc.getElementById("retry").addEventListener("click", function () {
      begin(env);
    });
    wireHostKey(env);
    wireDrawer(doc);
    return begin(env);
  }

  var api = {
    POLL_MS: POLL_MS,
    messageForResponse: messageForResponse,
    sessionIdFromSearch: sessionIdFromSearch,
    renderPresence: renderPresence,
    findCarriers: findCarriers,
    COHOST_POLL_MS: COHOST_POLL_MS,
    start: start,
  };
  globalThis.HncaZoomDay = api;

  if (!globalThis.HNCA_ZOOM_DAY_MANUAL_START) {
    start({
      document: globalThis.document,
      fetch: globalThis.fetch.bind(globalThis),
      ZoomMtg: globalThis.ZoomMtg,
      location: globalThis.location,
      isolated: globalThis.crossOriginIsolated === true,
      setInterval: globalThis.setInterval.bind(globalThis),
      delay: function (ms) { return new Promise(function (resolve) { globalThis.setTimeout(resolve, ms); }); },
    });
  }
})();
