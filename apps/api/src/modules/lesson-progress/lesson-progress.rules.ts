// Luật hoàn thành bài học nằm ở `@hnca/shared` để API (lệnh tính lại, read model) và worker (điểm danh Zoom) dùng đúng một bản.
export {
  LESSON_PROGRESS_STATUSES,
  LESSON_PROGRESS_MISSING,
  deriveLessonProgress,
  type LessonProgressStatus,
  type LessonProgressMissing,
  type LessonProgressSignals,
  type DerivedLessonProgress,
} from "@hnca/shared";
