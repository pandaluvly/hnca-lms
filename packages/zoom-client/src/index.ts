export { ZoomClient, MAX_REGISTRANTS_PER_CALL } from "./zoom-client.js";
export type {
  ZoomClientConfig,
  CreateMeetingInput,
  UpdateMeetingInput,
  ZoomMeeting,
  RegistrantInput,
  RegisteredRegistrant,
  RegistrantRef,
  RegistrantStatusAction,
  ParticipantAudioFile,
  RecordingFile,
  MeetingRecordings,
  RecordingDownload,
  UserRecordingFile,
  UserRecordingMeeting,
  ReportParticipant,
} from "./zoom-client.js";
export { ZoomApiError } from "./errors.js";
export type { ZoomErrorKind, ZoomErrorReason, ZoomApiErrorInit } from "./errors.js";
