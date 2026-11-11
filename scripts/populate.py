"""Loads mock data for the CampusSpace demo.

Prerequisites: the database exists and tables.sql, seed.sql and constraints.sql were run
(roles and cancellation reasons come from seed.sql).
Usage:  python scripts/populate.py       (reads DB_URL from .env)
Re-running wipes and reloads the mock data, so the demo always starts from the same state.
Never give explicit ids: the database generates them (GENERATED ALWAYS).
"""
import os
import random
from datetime import date, datetime, time, timedelta

import bcrypt
import psycopg

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

DEMO_PASSWORD = "demo1234"
TODAY = date.today()
random.seed(42)


def day(offset):
    return TODAY + timedelta(days=offset)


def main():
    url = os.environ["DB_URL"]
    pw_hash = bcrypt.hashpw(DEMO_PASSWORD.encode(), bcrypt.gensalt()).decode()
    with psycopg.connect(url) as conn:
        cur = conn.cursor()

        # ---- clean (role and cancellation_reason are kept: they come from seed.sql) ----
        cur.execute("""TRUNCATE reservation_participant, reservation, room_closure, room_facility,
                       room, app_user, time_slot, facility, room_type, building, department
                       RESTART IDENTITY CASCADE""")

        def ids(table, key, col):
            cur.execute(f"SELECT {col}, {key} FROM {table}")
            return dict(cur.fetchall())

        role_id = ids("role", "role_id", "label")
        reason_id = ids("cancellation_reason", "reason_id", "label")
        assert {"student", "professor", "admin"} <= set(role_id), "run seed.sql first"

        # ---- reference data ----
        departments = ["Computer Science", "Mathematics", "Law", "Biology", "Economics"]
        cur.executemany("INSERT INTO department (name) VALUES (%s)", [(d,) for d in departments])
        dep_id = ids("department", "department_id", "name")

        buildings = [("Library", "1 Campus Road"), ("Science Hall", "5 Campus Road"),
                     ("Engineering Center", "9 Campus Road")]
        cur.executemany("INSERT INTO building (name, address) VALUES (%s, %s)", buildings)
        bld_id = ids("building", "building_id", "name")

        room_types = ["Study room", "Project room", "Meeting room"]
        cur.executemany("INSERT INTO room_type (label) VALUES (%s)", [(t,) for t in room_types])
        type_id = ids("room_type", "room_type_id", "label")

        facilities = ["Whiteboard", "Projector", "Power outlets", "Large screen",
                      "Video conferencing", "Wheelchair access"]
        cur.executemany("INSERT INTO facility (label) VALUES (%s)", [(f,) for f in facilities])
        fac_id = ids("facility", "facility_id", "label")

        # one-hour slots from 08:00 to 20:00
        cur.executemany("INSERT INTO time_slot (start_time, end_time) VALUES (%s, %s)",
                        [(time(h), time(h + 1)) for h in range(8, 20)])
        cur.execute("SELECT EXTRACT(HOUR FROM start_time)::int, slot_id FROM time_slot")
        slot_id = dict(cur.fetchall())

        # ---- rooms: (name, building, type, floor, capacity) ----
        rooms = [
            ("LIB-101", "Library", "Study room", 1, 4), ("LIB-102", "Library", "Study room", 1, 4),
            ("LIB-103", "Library", "Study room", 1, 6), ("LIB-201", "Library", "Project room", 2, 8),
            ("SCI-101", "Science Hall", "Study room", 1, 4), ("SCI-201", "Science Hall", "Project room", 2, 8),
            ("SCI-202", "Science Hall", "Meeting room", 2, 12), ("SCI-301", "Science Hall", "Study room", 3, 2),
            ("ENG-101", "Engineering Center", "Study room", 1, 6),
            ("ENG-102", "Engineering Center", "Project room", 1, 10),
            ("ENG-201", "Engineering Center", "Study room", 2, 4),
            ("ENG-301", "Engineering Center", "Meeting room", 3, 12),
        ]
        room_id = {}
        for name, b, t, floor, cap in rooms:
            cur.execute("""INSERT INTO room (building_id, room_type_id, name, floor, capacity)
                           VALUES (%s, %s, %s, %s, %s) RETURNING room_id""",
                        (bld_id[b], type_id[t], name, floor, cap))
            room_id[name] = cur.fetchone()[0]
            for f in random.sample(facilities, random.randint(1, 3)):
                cur.execute("INSERT INTO room_facility (room_id, facility_id, quantity) VALUES (%s, %s, %s)",
                            (room_id[name], fac_id[f], random.randint(1, 2)))

        # ---- users ----
        student_names = ["Emma Laurent", "Lucas Martin", "Chloé Bernard", "Hugo Petit", "Léa Robert",
                         "Nathan Richard", "Manon Durand", "Louis Moreau", "Camille Simon",
                         "Jules Michel", "Sarah Lefebvre", "Tom Garcia"]
        prof_names = ["Dr. Isabelle Roux", "Dr. Marc Fournier", "Dr. Nadia Girard", "Dr. Paul Bonnet"]
        admin_names = ["Alex Admin", "Sam Admin"]
        users = ([(f"student{i+1:02d}", n, "student") for i, n in enumerate(student_names)]
                 + [(f"prof{i+1:02d}", n, "professor") for i, n in enumerate(prof_names)]
                 + [(f"admin{i+1:02d}", n, "admin") for i, n in enumerate(admin_names)])
        for uid, name, role in users:
            dep = None if role == "admin" else dep_id[random.choice(departments)]
            cur.execute("""INSERT INTO app_user (user_id, full_name, email, password_hash, role_id, department_id)
                           VALUES (%s, %s, %s, %s, %s, %s)""",
                        (uid, name, f"{uid}@campus.example", pw_hash, role_id[role], dep))
        role_of = {uid: role for uid, _, role in users}
        limit = {"student": 3, "professor": 10, "admin": None}

        # ---- reservation helpers (track conflicts and quotas like the real app would) ----
        taken_rooms, taken_users, active = set(), set(), {}

        def book(user, room, offset, hour, participants=(), cancelled_by=None, reason=None):
            key_r, key_u = (room, offset, hour), (user, offset, hour)
            if cancelled_by is None:
                assert key_r not in taken_rooms and key_u not in taken_users, f"conflict {key_r} {user}"
                lim = limit[role_of[user]]
                assert lim is None or active.get(user, 0) < lim, f"quota {user}"
                taken_rooms.add(key_r); taken_users.add(key_u); active[user] = active.get(user, 0) + 1
            cur.execute("""INSERT INTO reservation (user_id, room_id, slot_id, reservation_date,
                                                    cancelled_at, cancelled_by, reason_id)
                           VALUES (%s, %s, %s, %s, %s, %s, %s) RETURNING reservation_id""",
                        (user, room_id[room], slot_id[hour], day(offset),
                         datetime.now() if cancelled_by else None,
                         cancelled_by, reason_id[reason] if reason else None))
            rid = cur.fetchone()[0]
            for p in participants:
                cur.execute("INSERT INTO reservation_participant VALUES (%s, %s)", (rid, p))
            return rid

        # 1. student01 is AT the limit (3 active): any 4th booking must be refused
        book("student01", "LIB-102", 1, 10)
        book("student01", "SCI-101", 2, 14)
        book("student01", "ENG-201", 3, 9)
        # 2. slot already taken: LIB-101, day+1, 11:00 (try it with student02)
        book("student03", "LIB-101", 1, 11, participants=["student04", "student05"])
        # 3. student02 is busy day+1 at 12:00 (booking another room at 12:00 is refused too)
        book("student02", "SCI-101", 1, 12)
        # 4. live cancel / rebook demo: active booking LIB-102 day+1 at 15:00 (student04)
        book("student04", "LIB-102", 1, 15)
        # 5. history: cancelled by the user, slot then rebooked by someone else
        book("student06", "LIB-201", 2, 10, cancelled_by="student06", reason="cancelled by user")
        book("student07", "LIB-201", 2, 10)
        # 6. cancelled by mistake by an admin (can be restored by an admin)
        book("student08", "ENG-102", 2, 13, cancelled_by="admin01", reason="cancelled by admin")
        # 7. closed room: SCI-201 on day+4 has 3 active bookings (close it live as admin)
        for u, h in [("student09", 9), ("student10", 10), ("student11", 11)]:
            book(u, "SCI-201", 4, h)
        cur.execute("INSERT INTO room_closure (room_id, closure_date, reason) VALUES (%s, %s, %s)",
                    (room_id["LIB-103"], day(6), "Maintenance"))
        cur.execute("INSERT INTO room_closure (room_id, closure_date, reason) VALUES (%s, %s, %s)",
                    (room_id["ENG-301"], day(9), "Exam session"))
        # 8. groups, and student10 invited twice on the same slot (allowed: invitations don't bind)
        book("prof01", "SCI-202", 2, 16, participants=["student10", "student11", "student12", "student09"])
        book("prof02", "ENG-101", 2, 16, participants=["student10"])
        # 9. a professor well above 3 and an admin with many bookings (no limit)
        for i in range(6):
            book("prof01", "ENG-102", 1 + i, 10)
        for i in range(12):
            book("admin01", "ENG-301", 1 + i // 2, 9 if i % 2 == 0 else 13)

        # ---- filler: random bookings that respect every rule ----
        closed = {("SCI-201", 4), ("LIB-103", 6), ("ENG-301", 9)}
        keep_free = {"LIB-103"}                       # reserved for the live "book a free room" step
        candidates = [u for u, _, _ in users if u not in ("student01", "student02", "admin01", "admin02")]
        added = 0
        while added < 15:
            u, r = random.choice(candidates), random.choice([n for n, *_ in rooms if n not in keep_free])
            off, h = random.randint(1, 10), random.randint(8, 19)
            lim = limit[role_of[u]]
            if ((r, off) in closed or (r, off, h) in taken_rooms or (u, off, h) in taken_users
                    or (lim is not None and active.get(u, 0) >= lim)):
                continue
            book(u, r, off, h)
            added += 1
        conn.commit()

    print("Mock data loaded. Password for every account:", DEMO_PASSWORD)
    print(f"Demo day = {day(1)}  (today + 1)")
    print("""
DEMO CHEAT SHEET
  student01  at the 3-booking limit  -> any new booking is refused
  student02  books LIB-101 day+1 11:00 -> refused (slot taken by student03)
  student02  books another room day+1 12:00 -> refused (already in SCI-101 at 12:00)
  student04  cancel LIB-102 day+1 15:00, then student05 books it -> works
  LIB-103    no bookings (closed day+6) -> use it for the 'book a free room' step
  admin01    close SCI-201 on day+4 -> 3 bookings auto-cancelled ('room closed')
  admin01    restore student08's booking (ENG-102 day+2 13:00, cancelled by admin)
  prof01     7 active bookings (limit 10);  admin01 has 12 (no limit)""")


if __name__ == "__main__":
    main()