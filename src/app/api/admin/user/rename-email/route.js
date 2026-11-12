// Fix a wrong lecturer email everywhere at once (roster typos happen). Renames
// the identity email across User, Course.teacher_email, CalendarEvent
// (teacher_email/host/attendees) and TeacherAlias — case-insensitive match.
// Super-admin only. There's no safe way to do this from the normal user editor
// (email is the identity key), so it's a dedicated maintenance action.
import { connectToDb } from "@/lib/mongodb";
import { NextResponse } from "next/server";
import User from "@/models/user";
import Course from "@/models/course";
import CalendarEvent from "@/models/calendarEvent";
import TeacherAlias from "@/models/teacherAlias";
import { auth } from "@/lib/auth";
import { isSuperAdmin } from "@/lib/scope";

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const POST = async (request) => {
  const session = await auth();
  if (!isSuperAdmin(session?.user)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  await connectToDb();

  let { oldEmail, newEmail, merge } = await request.json().catch(() => ({}));
  oldEmail = String(oldEmail || "").trim().toLowerCase();
  newEmail = String(newEmail || "").trim().toLowerCase();
  if (!oldEmail || !newEmail || oldEmail === newEmail) {
    return NextResponse.json({ error: "Email cũ/mới không hợp lệ." }, { status: 400 });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
    return NextResponse.json({ error: "Email mới sai định dạng." }, { status: 400 });
  }

  const rx = { $regex: `^${esc(oldEmail)}$`, $options: "i" };
  const af = { arrayFilters: [{ e: { $regex: `^${esc(oldEmail)}$`, $options: "i" } }] };

  // Chuyển MỌI tham chiếu từ email cũ sang email mới trong các mảng, theo kiểu
  // dedupe-an-toàn (addToSet email mới RỒI pull email cũ) → không tạo trùng kể cả
  // khi một bản ghi đã có sẵn email mới (ca gộp). Dùng cho cả đổi-tên lẫn gộp.
  const moveArray = async (Model, field) => {
    const r = await Model.updateMany({ [field]: rx }, { $addToSet: { [field]: newEmail } });
    await Model.updateMany({ [field]: rx }, { $pull: { [field]: rx } });
    return r.modifiedCount || 0;
  };

  // lednam đã là một user khác → đây là GỘP (không hoàn tác). Chỉ chạy khi FE xác
  // nhận merge:true; nếu không, trả 409 kèm cờ needsMerge để FE hỏi.
  const clash = await User.findOne({ email: newEmail }).lean();
  if (clash) {
    if (!merge) {
      return NextResponse.json(
        {
          error: `Email ${newEmail} đã thuộc một user khác.`,
          needsMerge: true,
          message: `Tài khoản ${newEmail} đã tồn tại. Gộp toàn bộ dữ liệu của ${oldEmail} sang ${newEmail} rồi XOÁ ${oldEmail}? (không hoàn tác)`,
        },
        { status: 409 }
      );
    }
    // MERGE: dời tham chiếu sang user đã có, rồi xoá user cũ.
    const courses = await moveArray(Course, "teacher_email");
    const events = await moveArray(CalendarEvent, "teacher_email");
    const hosts = await moveArray(CalendarEvent, "host");
    const attendees = await moveArray(CalendarEvent, "attendees");
    const al = await TeacherAlias.updateMany({ email: rx }, { $set: { email: newEmail } });
    const del = await User.deleteOne({ email: rx });
    return NextResponse.json({
      success: true,
      merged: true,
      deletedOldUser: del.deletedCount || 0,
      changed: {
        courses,
        events,
        hosts,
        attendees,
        aliases: al.modifiedCount || 0,
      },
    });
  }

  // ĐỔI TÊN thuần (lednam chưa tồn tại) — giữ nguyên cơ chế cũ (thay tại chỗ).
  const u = await User.updateOne({ email: rx }, { $set: { email: newEmail } });
  const c = await Course.updateMany({ teacher_email: rx }, { $set: { "teacher_email.$[e]": newEmail } }, af);
  const ev = await CalendarEvent.updateMany({ teacher_email: rx }, { $set: { "teacher_email.$[e]": newEmail } }, af);
  const evh = await CalendarEvent.updateMany({ host: rx }, { $set: { "host.$[e]": newEmail } }, af);
  const eva = await CalendarEvent.updateMany({ attendees: rx }, { $set: { "attendees.$[e]": newEmail } }, af);
  const al = await TeacherAlias.updateMany({ email: rx }, { $set: { email: newEmail } });

  return NextResponse.json({
    success: true,
    merged: false,
    changed: {
      user: u.modifiedCount || 0,
      courses: c.modifiedCount || 0,
      events: ev.modifiedCount || 0,
      hosts: evh.modifiedCount || 0,
      attendees: eva.modifiedCount || 0,
      aliases: al.modifiedCount || 0,
    },
  });
};
