"use server";
import { connectToDb } from "@/lib/mongodb";
import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import Room from "@/models/room";
import { getToken } from "next-auth/jwt";
import { auth } from "@/lib/auth";
import CalendarEvent from "@/models/calendarEvent";
import { FilterError, parseRoomFilter, publicRoom } from "@/lib/scheduleAccess";

export const GET = async (request) => {
  try {
    const session = await auth();
    await connectToDb();
    const rooms = await Room.find();
    revalidateTag("room");
    return NextResponse.json(session?.user ? rooms : rooms.map(publicRoom));
  } catch (err) {
    console.log(err);
    // revalidateTag("room");
    return NextResponse.json([], {
      status: 400,
    });
  }
};

export const POST = async (request) => {
  try {
    const { filter } = await request.json();
    const query = parseRoomFilter(filter);
    const session = await auth();
    await connectToDb();
    const room = await Room.find(query);
    revalidateTag("room");
    return NextResponse.json(session?.user ? room : room.map(publicRoom));
  } catch (err) {
    if (err instanceof FilterError) console.warn("room: bộ lọc lạ:", err.message);
    else console.log(err);
    revalidateTag("room");
    return NextResponse.json([], {
      status: 400,
    });
  }
};

export const DELETE = async (request) => {
  const token = await auth();
  // check user
  const user = token?.user;
  try {
    await connectToDb();
    if (user && user.isAdmin) {
      let { ids } = await request.json();
      const result = await Room.deleteMany({
        _id: { $in: ids },
      });
      await CalendarEvent.deleteMany({ room: { $in: ids } });

      revalidateTag("room");
      return NextResponse.json(
        { success: true },
        {
          status: 201,
        }
      );
    } else {
      return NextResponse.json(
        { success: false },
        {
          status: 401,
        }
      );
    }
  } catch (err) {
    console.log(err);
    revalidateTag("room");
    return NextResponse.json(
      { success: false },
      {
        status: 400,
      }
    );
  }
};
