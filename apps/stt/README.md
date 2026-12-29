# hnca-stt — chuyển chữ tiếng lớp

Dịch vụ Python chạy nền, mỗi đêm giành việc từ API (`/stt/jobs/claim`), tải M4A của buổi học từ R2, chuyển chữ bằng
**PhoWhisper** (faster-whisper, int8, CPU) làm khung thời gian, nhờ **gpt-transcribe** (OpenAI) và/hoặc **Gemini** sửa chữ,
dùng **transcript Zoom** làm trọng tài tên người nói và từ nghi ngờ, rồi ghi file **VTT** lên R2 và báo `complete` cho API.

```
claim ─► tải M4A (+ VTT Zoom) ─► WAV 16 kHz mono ─► PhoWhisper (từ + mốc + xác suất)
      ─► chia khúc ~5 phút ở chỗ lặng ─► mỗi khúc: mp3 64 kbps ─► OpenAI / Gemini ─► ghép (merge) ─► VTT
      ─► (tuỳ chọn) dọn chữ bằng LLM ─► tải VTT lên R2 (<output_prefix>transcript.<openai|gemini>.vtt) ─► complete
```

Khúc nào hỏng thì **cả việc hỏng**: không ghi VTT nào, báo `fail` với mã ngắn, API cho thử lại (tối đa 3 lần, cách nhau 6 giờ).
Bước dọn chữ thì ngược lại: lỗi ở bước này **không** làm hỏng việc, xem [Dọn chữ bằng LLM](#dọn-chữ-bằng-llm).

## Chạy

```bash
python -m hnca_stt          # nhịp hằng đêm: ngủ tới STT_START_HOUR (giờ STT_TIMEZONE), chạy hết việc, ngủ tiếp
python -m hnca_stt --once   # chạy một lượt ngay rồi thoát (thử máy mới, chạy bù)
```

Docker: `docker build -f apps/stt/Dockerfile apps/stt`, gắn thư mục model vào `STT_MODEL_DIR`, truyền biến môi trường bên dưới.
Máy phải cài `ffmpeg` (image đã có). Máy cần ~4 GB RAM trống khi PhoWhisper chạy; hết lượt thì dịch vụ bỏ model rồi trả heap trống về cho hệ điều hành (`malloc_trim`, chỉ có trên glibc).

**Nhận dạng theo cửa sổ.** WAV cả buổi không bao giờ nằm trọn trong RAM: `Transcriber.transcribe` đọc từng cửa sổ khoảng 10 phút
(`WINDOW_SECONDS`), đổi sang float32 rồi đưa vào model, xong bỏ. Mốc cắt giữa hai cửa sổ rơi vào chỗ lặng nhất trong ±30 giây quanh
mốc đều đặn; mỗi cửa sổ đọc thêm lề 5 giây (`MARGIN_SECONDS`) hai đầu để từ sát chỗ cắt được nghe trọn. Mỗi từ thuộc đúng một cửa
sổ, theo trung điểm của từ, nên không lặp hay mất từ ở biên; mốc của từ được cộng bù về giờ của cả buổi. Đầu ra vẫn là
`list[Segment]`. Bộ nhớ của riêng bước này xấp xỉ một cửa sổ (~60 MB trên buổi 4 giờ), không tăng theo độ dài buổi.

**VTT Zoom.** Việc có thể mang VTT `TRANSCRIPT` (có tên người nói) hoặc VTT `CC` (phụ đề chạy theo lời nói, không có tên). `parse_zoom_vtt`
chỉ nhận tên người nói khi ít nhất một nửa số cue có dạng `Tên: lời`; file `CC` giữ nguyên lời từng cue và không gán người nói.

## Biến môi trường

| Biến | Bắt buộc | Mặc định | Ý nghĩa |
|---|---|---|---|
| `STT_API_BASE_URL` | ✅ | — | Gốc URL API (`https://…`), không có `/` cuối. |
| `STT_SERVICE_TOKEN` | ✅ | — | Phải trùng `STT_SERVICE_TOKEN` của API, ≥ 32 ký tự. |
| `R2_ENDPOINT` | ✅ | — | `https://<account>.r2.cloudflarestorage.com`. |
| `R2_BUCKET` | ✅ | — | Tên bucket. **Bắt buộc trùng `R2_BUCKET_NAME` của `hnca-api`**: API `HEAD`/đọc VTT ở bucket của nó khi `complete` và khi phát phụ đề, nên dịch vụ ghi sai bucket thì `complete` bị `409 STT_OUTPUT_NOT_ON_STORAGE` (job `failed`) hoặc phụ đề không bao giờ hiện. Dịch vụ không tự kiểm được bucket của API; kiểm tay lúc cấu hình. |
| `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` | ✅ | — | Khoá R2 **riêng cho dịch vụ này**: đọc `zoom-recordings/`, ghi `*.vtt` trong đó. |
| `STT_MODEL_DIR` | ✅ | — | Thư mục model PhoWhisper đã đổi sang CTranslate2 int8. |
| `STT_CLOUD_PROVIDER` | ✅ | — | `openai`, `gemini` hoặc `both`. Không có mặc định: phải chọn có chủ ý. |
| `OPENAI_API_KEY` | khi dùng `openai`/`both` hoặc `STT_CLEANUP_PROVIDER=openai` | — | |
| `GEMINI_API_KEY` | khi dùng `gemini`/`both` hoặc `STT_CLEANUP_PROVIDER=gemini` | — | |
| `ANTHROPIC_API_KEY` | khi `STT_CLEANUP_PROVIDER=anthropic` | — | |
| `STT_OPENAI_MODEL` | | `gpt-transcribe` | |
| `STT_GEMINI_MODEL` | | `gemini-3.5-transcribe` | |
| `STT_CLEANUP_PROVIDER` | | `none` | Bước dọn chữ: `none` (tắt), `gemini`, `openai` hoặc `anthropic`. Thiếu ⇒ `none`; giá trị khác ⇒ thoát mã 64. Bật ⇒ chữ bản chép đi tới nhà cung cấp, đọc [Dữ liệu gửi ra ngoài](#dữ-liệu-gửi-ra-ngoài) trước. |
| `STT_CLEANUP_MODEL` | ✅ khi `openai`/`anthropic` | `gemini-3.8-flash` (chỉ khi `gemini`) | Model cho bước dọn chữ; bỏ qua khi `none`. `openai`/`anthropic` không có mặc định (không đoán tên model): thiếu ⇒ thoát mã 78. |
| `STT_CPU_THREADS` | | `4` | Luồng CPU cho PhoWhisper (1–256). |
| `STT_START_HOUR` | | `1` | Giờ bắt đầu chạy hằng đêm (0–23). |
| `STT_TIMEZONE` | | `Asia/Ho_Chi_Minh` | |
| `STT_WORK_DIR` | | thư mục tạm của hệ điều hành | Nơi tải audio; mỗi việc một thư mục `hnca-stt-*` mode 0700, xoá ngay khi xong hoặc lỗi. |
| `STT_KUMA_PUSH_URL` | nên có | — | URL push monitor của Uptime Kuma; gọi sau mỗi lượt (`up` khi không việc nào hỏng, `down` khi có). |
| `SENTRY_DSN` | nên có | — | DSN project `hnca-stt` trên GlitchTip; mỗi việc hỏng gửi một sự kiện có stack trace và tag `error_code`, chuỗi lỗi bị thay bằng `<redacted>`. Vắng ⇒ cảnh báo lúc khởi động, không gửi gì. |
| `STT_HEALTH_PORT` | | `8080` | `GET /healthz` trả trạng thái nhịp (không chứa nội dung việc). |

Thiếu biến bắt buộc ⇒ thoát mã **78**, sai dạng ⇒ mã **64**; stderr chỉ nêu **tên** biến, không bao giờ giá trị.

## Dọn chữ bằng LLM

Mặc định tắt. `STT_CLEANUP_PROVIDER=gemini|openai|anthropic` thêm một bước giữa ghép và ghi VTT, cho từng nhà cung cấp chép chữ: LLM sửa chính
tả, dấu thanh, dấu câu và thuật ngữ trong `vocabulary.txt`.

- **Chỉ `text` được đổi.** Mỗi lô khoảng 40 cue gửi đi dạng `{i, text}`; `start`, `end` và tên người nói lấy lại từ cue gốc theo `i`,
  không bao giờ lấy từ phản hồi.
- **Kiểm từng lô.** Phản hồi phải là JSON đúng tập `i` của lô, không `i` trùng, `text` không rỗng, độ dài mỗi cue trong
  [0,5×; 1,6×] bản gốc (cue ≤ 12 ký tự được miễn), không chứa `-->`. Xuống dòng bị gập thành dấu cách. Sai ⇒ **cả lô đó** giữ bản thô,
  các lô khác vẫn dọn.
- **Lỗi không làm hỏng việc.** Timeout, HTTP lỗi, JSON hỏng, kiểm sai, quá trần 60 phút mỗi việc ⇒ lô liên quan dùng bản thô, việc vẫn
  `complete`. Mỗi lời gọi tối đa 60 giây, thử lại 2 lần cho 429, 500, 502, 503, 504 và lỗi mạng (anthropic thêm 529). Lô đang chạy khi chạm trần vẫn chạy nốt (tối đa 3 lần
  gọi kèm thời gian chờ thử lại).
- **Còn lô thô thì báo.** Việc vẫn `complete`, nhưng `cleanup_batches_failed > 0` ⇒ một sự kiện GlitchTip mức `warning`, thẻ
  `error_code=cleanup_incomplete` kèm số lô thô và tổng cue (chỉ số đếm, không chữ).
- **`stats`** (chỉ số): `cleanup_cues_total`, `cleanup_cues_changed`, `cleanup_batches_failed` và số lô theo mã lỗi
  (`cleanup_<nhà>_timeout`, `cleanup_<nhà>_network`, `cleanup_<nhà>_http_<mã>`, `cleanup_<nhà>_bad_response`,
  `cleanup_<nhà>_invalid`, `cleanup_<nhà>_budget`, `cleanup_<nhà>_error`; `<nhà>` là `gemini`, `openai` hoặc `anthropic`). Tập khoá là
  tập đóng (tối đa 19 khoá): `http_<mã>` chỉ có cho 400, 401, 403, 404, 429, 500, 502, 503, 504; mã HTTP khác gộp vào `http_other`, mã
  lạ gộp vào `error`, để payload `complete` không vượt trần 50 khoá của API. Tắt dọn chữ ⇒ không có khoá `cleanup_*` nào.
- **Lưu cả hai bản.** Khi bật, bản thô lên `<output_prefix>transcript.<provider>.raw.vtt` (khoá phụ, API không biết tới) và bản đã dọn lên
  khoá `transcript.<provider>.vtt` mà API nhận. Lùi lại = đặt `STT_CLEANUP_PROVIDER=none` cho các việc sau; bản thô của việc cũ còn trên
  R2 để so sánh hoặc khôi phục tay. Không ghi được bản thô ⇒ việc hỏng với `r2_upload_failed`.
- **Ba nhà cung cấp, cùng giao thức.** `gemini` gọi `generateContent`; `openai` gọi Chat Completions với `response_format` JSON schema;
  `anthropic` gọi Messages API (`x-api-key`, `anthropic-version`) với công cụ ép buộc để nhận JSON có cấu trúc. Không đặt `temperature`.
  Mỗi lô tối đa 3 lần gọi (429, 500, 502, 503, 504, lỗi mạng và 529 của anthropic thử lại có lùi).
- **Trên prod** đang đặt `STT_CLEANUP_PROVIDER=gemini`; thông báo riêng tư (`apps/web/app/chinh-sach-quyen-rieng-tu/noi-dung.tsx`)
  nêu cả ba nhà cung cấp dọn chữ.

## Chuẩn bị model PhoWhisper (một lần, trên máy chạy dịch vụ)

Image không mang model (nặng và đổi theo phiên bản). Đổi bản HuggingFace `vinai/PhoWhisper-large` sang CTranslate2 int8:

```bash
python -m venv /tmp/conv && /tmp/conv/bin/pip install ctranslate2 transformers[torch] sentencepiece
/tmp/conv/bin/ct2-transformers-converter --model vinai/PhoWhisper-large \
  --output_dir /srv/hnca-stt/phowhisper-large-ct2-int8 --quantization int8 \
  --copy_files tokenizer.json preprocessor_config.json
```

Rồi gắn `/srv/hnca-stt/phowhisper-large-ct2-int8` vào container làm `STT_MODEL_DIR`. Dịch vụ nạp bằng
`WhisperModel(dir, device="cpu", compute_type="int8")`.

## Đổi máy

Dịch vụ không giữ trạng thái: hàng đợi và lease nằm ở API/Postgres, kết quả ở R2. Đổi máy = dựng lại với cùng biến môi trường
và thư mục model; tắt máy cũ trước, hoặc để lease 30 phút của việc đang chạy hết hạn (việc bị giành lại, tính vào số lần thử).

## Dữ liệu gửi ra ngoài

| Bên nhận | Gửi gì | Khi nào |
|---|---|---|
| OpenAI (`gpt-transcribe`) | khúc mp3 ~5 phút của buổi học | `STT_CLOUD_PROVIDER` là `openai`/`both` |
| Google (Gemini, chép chữ) | khúc mp3 ~5 phút, xoá khỏi Files API ngay sau khi dùng | `STT_CLOUD_PROVIDER` là `gemini`/`both` |
| Google (Gemini, dọn chữ) | **chữ** của bản chép đã ghép, từng lô ~40 câu, dạng `{i, text}` kèm danh sách thuật ngữ; không gửi tên người nói, mốc giờ hay âm thanh | `STT_CLEANUP_PROVIDER=gemini` |
| OpenAI (dọn chữ) | như dòng Gemini dọn chữ | `STT_CLEANUP_PROVIDER=openai` |
| Anthropic (dọn chữ) | như dòng Gemini dọn chữ | `STT_CLEANUP_PROVIDER=anthropic` |

Chữ bản chép là lời học viên nói trong lớp, nên bật dọn chữ là thêm một nhà xử lý nhận **chữ**, không chỉ tiếng.

## Đo chất lượng bản chép

Hai script chạy tay trong `apps/stt` (cần venv của mục "Phát triển"), không thuộc dịch vụ và không gọi mạng trừ khi chạy `don_thu.py`:

```bash
.venv/bin/python tools/cham_diem.py <tham_chieu.txt> <ban.vtt|ban.txt>
.venv/bin/python tools/don_thu.py <in.vtt> <out.vtt>   # cần STT_CLEANUP_PROVIDER (+ khoá, + STT_CLEANUP_MODEL tuỳ nhà)
```

- **`cham_diem.py`** so một bản chép với bản tham chiếu đã sửa tay. Từ: NFC, chữ thường, bỏ dấu câu ở hai đầu; so bằng
  `difflib.SequenceMatcher`. **Sai/thiếu** = từ tham chiếu bị thay + từ tham chiếu bị mất; từ thừa của bản chấm được đếm riêng và không
  vào tỷ lệ. **Người nói** = trên các từ khớp, họ/tên cuối của nhãn tham chiếu trùng người nói của cue. Tham chiếu là văn bản có nhãn
  `Tên: lời` (dòng trước nhãn đầu tiên là tiêu đề và bị bỏ); bản chấm là VTT của dịch vụ hoặc văn bản (có hoặc không nhãn). Chỉ in số đếm.
- **`don_thu.py`** chạy đúng bước dọn chữ của dịch vụ (cùng `build_deps`, lô, kiểm phản hồi, trần thời gian) trên một file VTT rồi ghi VTT
  mới; `stats` in ra stderr. Không cần biến R2 hay API của dịch vụ. Đo bản dọn: chạy `don_thu.py` rồi `cham_diem.py` trên cả bản thô lẫn
  bản dọn với cùng một tham chiếu.
- Dữ liệu thật (tham chiếu, VTT) để ngoài repo; gửi chữ lên nhà cung cấp khi chạy `don_thu.py` là đúng như mục "Dữ liệu gửi ra ngoài".

## Quyền riêng tư

Âm thanh và chữ chuyển được chứa lời học viên. Dịch vụ **không log** chữ chuyển được, token, khoá R2, mã giữ việc hay URL: log
chỉ có id việc, mã lỗi ngắn và số đếm. File audio chỉ tồn tại trong thư mục tạm của việc đang chạy. Khúc mp3 gửi lên OpenAI/Gemini theo `STT_CLOUD_PROVIDER`; khi bật dọn chữ, **chữ** bản chép đã ghép còn đi tới nhà cung cấp của `STT_CLEANUP_PROVIDER` (Google, OpenAI hoặc Anthropic, xem bảng trên);
bản Gemini được xoá khỏi Files API ngay sau khi dùng (cả khi lỗi). Xoá lỗi (trừ 404) ⇒ khúc và cả việc hỏng với mã `gemini_delete_failed`, không ghi VTT: file tiếng lớp còn trên Gemini thì không được báo xong.

## Phát triển

```bash
python3.11 -m venv .venv && .venv/bin/pip install -r requirements-dev.txt
.venv/bin/ruff check . && .venv/bin/ruff format --check . && .venv/bin/pytest
```

Test không gọi mạng, không cần model, không cần ffmpeg (một test đi vòng ffmpeg thật tự bỏ qua khi máy không có).
Từ điển `vocabulary.txt` (một từ/cụm một dòng) vào prompt của đám mây và của bước dọn chữ, và giúp merge nhận ra thuật ngữ.
