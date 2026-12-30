"use server";
import { connectToDb } from "@/lib/mongodb";
import { NextResponse } from "next/server";
import CalendarEvent from "@/models/calendarEvent";
import ViewShare from "@/models/viewShare";
import Course from "@/models/course"; // used for class-based shares
import "@/models/room";
import { auth } from "@/lib/auth";
import { publicCourse, publicSlot } from "@/lib/scheduleAccess";

export const GET = async (request, { params }) => {
  try {
    await connectToDb();
    const token = params.token;
    
    if (!token) return NextResponse.json([], { status: 400 });

    const share = await ViewShare.findOne({ token }).populate("rooms");
    if (!share) return NextResponse.json({ message: "Invalid or expired share link" }, { status: 404 });

    // Enforce Login if required
    if (share.settings.requireLogin) {
       const session = await auth();
       if (!session || !session.user) {
          return NextResponse.json({ message: "Login required to view this schedule", authRequired: true }, { status: 401 });
       }
    }

    // A share can cover rooms and/or whole classes (by class_id).
    const roomIds = (share.rooms || []).map(r => r._id);
    const classes = share.classes || [];
    let courseIds = [];
    if (classes.length) {
        const courses = await Course.find({ class_id: { $in: classes } }, "_id").lean();
        courseIds = courses.map(c => c._id);
    }

    const orClauses = [];
    if (roomIds.length) orClauses.push({ room: { $in: roomIds } });
    if (courseIds.length) orClauses.push({ course: { $in: courseIds } });
    if (!orClauses.length) return NextResponse.json([]);

    const events = await CalendarEvent.find({
        $or: orClauses,
        status: 'approved',
        isCancelled: false
    })
    .populate('course')
    .populate('room')
    .lean();

    // Mask restricted information. Dựng lại từng lịch từ các trường được phép thay
    // vì xoá bớt: người dự, chủ trì, ghi chú và email nằm trong môn học trước đây
    // vẫn lọt ra dù link đã tắt "hiện giảng viên".
    const maskedEvents = events.map(e => {
        const titleParts = [];
        // "Show Course Names" (displayEventDetail) reveals the name — either the
        // course title (class events) or the event's own title (room bookings).
        const name = e.course?.title || e.title;
        if (share.settings.displayEventDetail && name) {
            titleParts.push(name);
            if (share.settings.displayClassInfo && e.course?.class_id?.length) {
                titleParts.push(`(${e.course.class_id.join(', ')})`);
            }
        } else {
            titleParts.push("Occupied");
        }

        if (share.settings.displayTeacherInfo && e.teacher_email && e.teacher_email.length > 0) {
            titleParts.push(`- ${e.teacher_email.join(', ')}`);
        }

        return {
            ...publicSlot(e),
            title: titleParts.join(' '),
            teacher_email: share.settings.displayTeacherInfo ? e.teacher_email : undefined,
            course: share.settings.displayEventDetail
                ? publicCourse(e.course, { showClasses: share.settings.displayClassInfo })
                : undefined,
        };
    });

    return NextResponse.json(maskedEvents);
  } catch (err) {
    console.log(err);
    return NextResponse.json([], { status: 500 });
  }
};
