/** Context của 1 lesson đang ingest — dùng chung giữa `ingest-resource.ts` và `ingest-video.ts` (tránh định nghĩa trùng lệch nhau). */
export interface IngestLessonContext {
  curriculumVersionId: bigint;
  lessonId: bigint;
  lessonTitle: string;
  sessionNumber: number;
}
