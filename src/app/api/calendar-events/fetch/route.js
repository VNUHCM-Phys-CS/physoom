"use server";
import { connectToDb } from "@/lib/mongodb";
import { NextResponse } from "next/server";
import CalendarEvent from "@/models/calendarEvent";
import Course from "@/models/course";
import Room from "@/models/room"; // also registers Room for .populate("room")
import ClassGroupOverride from "@/models/classGroupOverride";
import { classGroupQuery } from "@/lib/classGroup";
import { auth } from "@/lib/auth";
import { FilterError, parseEventFilter, publicEvent } from "@/lib/scheduleAccess";

export const POST = async (request) => {
  try {
    const { filter, isApproximate } = await request.json();
    const { match, classIds, room } = parseEventFilter(filter);

    // Safety: never dump the whole collection. An empty filter usually means a
    // missing class_id that JSON.stringify dropped — return nothing instead.
    if (!match && !classIds) return NextResponse.json([]);

    const session = await auth();
    await connectToDb();

    // Chưa đăng nhập: chỉ xem lịch của một phòng đang mở cho đặt (trang
    // /book/[phòng]), bản rút gọn không có người và nội dung họp.
    if (!session?.user) {
      if (!room || !(await Room.exists({ _id: room, isBookable: true }))) {
        return NextResponse.json([], { status: 401 });
      }
      const events = await CalendarEvent.find({ room }).populate("course").populate("room").lean();
      return NextResponse.json(events.map(publicEvent));
    }

    let query = match;
    if (classIds) {
      // Merge only trailing sub-section letters (_A/_B/_C or glued) into their
      // group; keep 25VLH, _DKD1, _DKD2 distinct. Manual overrides win.
      const overrides = await ClassGroupOverride.find({}, "classId group").lean();
      const courses = await Course.find(
        classGroupQuery({ classIds, isApproximate, overrides }),
        ["_id"]
      ).lean();
      query = { course: { $in: courses.map((d) => d._id) } };
    }

    const events = await CalendarEvent.find(query).populate("course").populate("room").exec();
    return NextResponse.json(events);
  } catch (err) {
    if (err instanceof FilterError) console.warn("calendar-events/fetch: bộ lọc lạ:", err.message);
    else console.log(err);
    return NextResponse.json([], { status: 400 });
  }
};
