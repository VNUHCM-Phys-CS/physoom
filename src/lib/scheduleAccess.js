// Hai lớp chắn cho các đường API lịch / môn / phòng:
//
//  1. parse*Filter — chỉ nhận đúng những điều kiện lọc mà giao diện dùng. Trước
//     đây bộ lọc do trình duyệt gửi lên đi thẳng vào Mongo, nên ai cũng chèn được
//     $where, $regex, $ne… để dò dữ liệu hoặc làm nghẽn CSDL.
//  2. public* — bản rút gọn cho người CHƯA đăng nhập: phòng, giờ, môn, lớp. Không
//     email, không người dự, không tên/ghi chú của cuộc họp.
//
// Thêm điều kiện lọc mới ở giao diện thì phải khai thêm ở đây, nếu không API trả 400.
import mongoose from "mongoose";
import { escapeRegex } from "@/lib/classGroup";

export class FilterError extends Error {}

const MAX_TEXT = 300;
const MAX_LIST = 500;
const EVENT_STATUS = ["pending", "approved", "rejected"];

// JSON.stringify đã bỏ khoá undefined; null và "" coi như không lọc theo khoá đó.
const isBlank = (v) => v === undefined || v === null || v === "";

function text(value, key) {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string" || value.length > MAX_TEXT) throw new FilterError(key);
  return value;
}

function textList(value, key) {
  const list = Array.isArray(value) ? value : [value];
  if (list.length > MAX_LIST) throw new FilterError(key);
  return list.filter((v) => !isBlank(v)).map((v) => text(v, key));
}

function objectId(value, key) {
  if (typeof value !== "string" || !/^[0-9a-f]{24}$/i.test(value)) throw new FilterError(key);
  return new mongoose.Types.ObjectId(value);
}

function date(value, key) {
  const d = new Date(text(value, key));
  if (Number.isNaN(d.getTime())) throw new FilterError(key);
  return d;
}

// Object thường có đúng các khoá cho phép; mọi thứ khác bị từ chối.
function plainObject(value, allowedKeys, label = "filter") {
  if (isBlank(value)) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new FilterError(label);
  const extra = Object.keys(value).find((k) => !allowedKeys.includes(k));
  if (extra) throw new FilterError(extra);
  return value;
}

// "a@x" | ["a@x"] | { $in: ["a@x"] }
function emailMatch(value, key) {
  if (typeof value === "string") return text(value, key);
  if (Array.isArray(value)) return { $in: textList(value, key) };
  const { $in } = plainObject(value, ["$in"], key);
  return { $in: textList($in ?? [], key) };
}

/**
 * Bộ lọc của /api/calendar-events/fetch.
 * @returns {{ match: object|null, classIds: string[]|null, room: ObjectId|null }}
 *   match = null khi không có điều kiện nào (không bao giờ trả cả bảng).
 */
export function parseEventFilter(raw) {
  const f = plainObject(raw, ["room", "teacher_email", "course.class_id", "$or"]);
  const match = {};
  if (!isBlank(f.room)) match.room = objectId(f.room, "room");
  if (!isBlank(f.teacher_email)) match.teacher_email = emailMatch(f.teacher_email, "teacher_email");
  // Lịch cá nhân: dạy, chủ trì hoặc được mời — [{ teacher_email }, { host }, { attendees }].
  if (!isBlank(f.$or)) {
    if (!Array.isArray(f.$or) || !f.$or.length || f.$or.length > 3) throw new FilterError("$or");
    match.$or = f.$or.map((clause) => {
      const c = plainObject(clause, ["teacher_email", "host", "attendees"], "$or");
      const keys = Object.keys(c);
      if (keys.length !== 1) throw new FilterError("$or");
      return { [keys[0]]: text(c[keys[0]], "$or") };
    });
  }
  const classIds = isBlank(f["course.class_id"])
    ? null
    : textList(f["course.class_id"], "course.class_id");
  return {
    match: Object.keys(match).length ? match : null,
    classIds,
    room: match.room ?? null,
  };
}

/** Bộ lọc của POST /api/booking (gộp theo chuỗi buổi học). */
export function parseBookingFilter(raw) {
  const f = plainObject(raw, [
    "course", "room", "teacher_email", "status", "dateFrom", "dateTo", "course.class_id",
  ]);
  const match = {};
  if (!isBlank(f.course)) match.course = objectId(f.course, "course");
  if (!isBlank(f.room)) match.room = objectId(f.room, "room");
  if (!isBlank(f.teacher_email)) match.teacher_email = emailMatch(f.teacher_email, "teacher_email");
  if (!isBlank(f.status)) {
    if (!EVENT_STATUS.includes(f.status)) throw new FilterError("status");
    match.status = f.status;
  }
  // Date-window scoping: keep only series that have an actual occurrence
  // overlapping [dateFrom, dateTo]. Applied at the occurrence level BEFORE the
  // per-series $group, so a class scheduled in another week/term (no session in
  // this window) is excluded and won't falsely block the grid.
  if (!isBlank(f.dateFrom) && !isBlank(f.dateTo)) {
    match.start = { $lt: date(f.dateTo, "dateTo") };
    match.end = { $gt: date(f.dateFrom, "dateFrom") };
  }
  const classIds = isBlank(f["course.class_id"])
    ? null
    : textList(f["course.class_id"], "course.class_id");
  return { match, classIds };
}

/** Bộ lọc của POST /api/course. */
export function parseCourseFilter(raw) {
  const f = plainObject(raw, ["teacher_email", "course_id", "course_id_extend", "class_id"]);
  const match = {};
  if (!isBlank(f.teacher_email)) match.teacher_email = emailMatch(f.teacher_email, "teacher_email");
  if (!isBlank(f.course_id)) match.course_id = text(f.course_id, "course_id");
  // Nhập Excel tra môn theo bộ ba khoá, nên "mã lớp 2" trống vẫn là một điều kiện.
  if (f.course_id_extend !== undefined) {
    match.course_id_extend =
      f.course_id_extend === null ? null : text(f.course_id_extend, "course_id_extend");
  }
  // Mảng = khớp đúng cả danh sách lớp (khoá duy nhất của môn), không phải "một trong".
  if (!isBlank(f.class_id)) {
    match.class_id = Array.isArray(f.class_id)
      ? textList(f.class_id, "class_id")
      : text(f.class_id, "class_id");
  }
  return match;
}

/** Bộ lọc của POST /api/room. */
export function parseRoomFilter(raw) {
  const f = plainObject(raw, ["title", "location", "limit"]);
  const match = {};
  if (!isBlank(f.title)) {
    if (typeof f.title === "object") {
      // { $regex: "cs1" } = tên có chứa "cs1" (chữ thường, không phải biểu thức).
      const { $regex } = plainObject(f.title, ["$regex"], "title");
      match.title = { $regex: escapeRegex(text($regex, "title")) };
    } else {
      match.title = text(f.title, "title");
    }
  }
  if (!isBlank(f.location)) match.location = text(f.location, "location");
  if (!isBlank(f.limit)) {
    // Môn chưa có sĩ số → { } sau khi JSON hoá: không lọc theo sức chứa.
    const { $gte } = plainObject(f.limit, ["$gte"], "limit");
    if (!isBlank($gte)) {
      if (typeof $gte !== "number" || !Number.isFinite($gte)) throw new FilterError("limit");
      match.limit = { $gte };
    }
  }
  return match;
}

// ── Bản công khai ──────────────────────────────────────────────────────────

const pick = (o, keys) =>
  Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
const plain = (doc) => (typeof doc?.toObject === "function" ? doc.toObject() : doc);

export function publicRoom(room) {
  const r = plain(room);
  if (!r?._id) return undefined;
  return pick(r, ["_id", "title", "limit", "location", "category", "isBookable", "note"]);
}

export function publicCourse(course, { showClasses = true } = {}) {
  const c = plain(course);
  if (!c?._id) return undefined;
  return pick(c, [
    "_id", "title", "credit", "duration", "population", "start_date",
    ...(showClasses ? ["class_id"] : []),
  ]);
}

const EVENT_KEYS = [
  "_id", "type", "status", "start", "end", "series_id", "weekday", "location", "time_slot",
];

/** Khung giờ của một lịch, chưa có tên, môn hay người. */
export function publicSlot(event) {
  const e = plain(event);
  return { ...pick(e, EVENT_KEYS), room: publicRoom(e.room) };
}

/** Lịch cho người chưa đăng nhập: tên môn / kỳ / ngày nghỉ; việc khác chỉ báo bận. */
export function publicEvent(event) {
  const e = plain(event);
  const course = publicCourse(e.course);
  const title =
    e.type === "term" || e.type === "holiday" ? e.title : course?.title || "Occupied";
  return { ...publicSlot(e), title, course };
}
