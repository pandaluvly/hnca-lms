# hnca-stt — dịch vụ chuyển chữ tiếng lớp chạy nền trên máy có CPU rảnh (không build trong Coolify của app khác).
# Build: `docker build -f apps/stt/Dockerfile apps/stt`. Model PhoWhisper đã đổi sang CTranslate2 int8 được gắn vào
# `STT_MODEL_DIR` lúc chạy (xem README.md), KHÔNG nằm trong image.
FROM python:3.11-slim-bookworm

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY hnca_stt ./hnca_stt
COPY vocabulary.txt ./

ARG SOURCE_COMMIT=unknown
ENV SOURCE_COMMIT=$SOURCE_COMMIT \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    STT_WORK_DIR=/work

RUN useradd --system --create-home --uid 10001 stt && mkdir /work && chown stt /work
USER stt

EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=30s --retries=3 \
  CMD python -c "import urllib.request,os;urllib.request.urlopen('http://127.0.0.1:%s/healthz' % os.environ.get('STT_HEALTH_PORT','8080'),timeout=4)"

CMD ["python", "-m", "hnca_stt"]
