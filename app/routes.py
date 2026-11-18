from datetime import date

import bcrypt
from flask import Blueprint, jsonify, request
from psycopg import IntegrityError

from .db import transaction

api = Blueprint("api", __name__, url_prefix="/api")


class ApiError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


@api.errorhandler(ApiError)
def handle_api_error(error):
    return jsonify(error=error.message), error.status


def actor():
    user_id = request.headers.get("X-User-ID")
    if not user_id:
        raise ApiError("Missing X-User-ID header", 401)
    with transaction() as (_, cur):
        cur.execute("""SELECT u.user_id, u.full_name, u.is_active,
                              r.label AS role
                       FROM app_user u JOIN role r USING (role_id)
                       WHERE u.user_id = %s""", (user_id,))
        user = cur.fetchone()
    if not user:
        raise ApiError("Unknown user", 401)
    if not user["is_active"]:
        raise ApiError("Inactive account", 403)
    return user


def require_admin(user):
    if user["role"] != "admin":
        raise ApiError("Administrator access required", 403)


@api.post("/login")
def login():
    data = request.get_json(silent=True) or {}
    user_id, password = data.get("user_id"), data.get("password")
    if not user_id or not password:
        raise ApiError("user_id and password are required")
    with transaction() as (_, cur):
        cur.execute("""SELECT u.user_id, u.full_name, u.password_hash,
                              u.is_active, r.label AS role
                       FROM app_user u JOIN role r USING (role_id)
                       WHERE u.user_id = %s""", (user_id,))
        user = cur.fetchone()
    if not user or not bcrypt.checkpw(password.encode(), user["password_hash"].encode()):
        raise ApiError("Invalid credentials", 401)
    if not user["is_active"]:
        raise ApiError("Inactive account", 403)
    return jsonify(user_id=user["user_id"], full_name=user["full_name"], role=user["role"])


@api.get("/departments")
def departments():
    actor()
    with transaction() as (_, cur):
        cur.execute("SELECT * FROM department ORDER BY name")
        return jsonify(cur.fetchall())


@api.get("/rooms")
def rooms():
    actor()
    with transaction() as (_, cur):
        cur.execute("""SELECT r.room_id, r.name, r.floor, r.capacity, r.is_active,
                              b.name AS building, rt.label AS room_type
                       FROM room r
                       JOIN building b USING (building_id)
                       JOIN room_type rt USING (room_type_id)
                       ORDER BY b.name, r.name""")
        return jsonify(cur.fetchall())


@api.get("/slots")
def slots():
    actor()
    with transaction() as (_, cur):
        cur.execute("SELECT * FROM time_slot ORDER BY start_time")
        return jsonify(cur.fetchall())


@api.get("/room/<int:room_id>/availability")
def room_availability(room_id):
    actor()
    reservation_date = request.args.get("date")
    if not reservation_date:
        raise ApiError("date query parameter is required")
    try:
        date.fromisoformat(reservation_date)
    except ValueError:
        raise ApiError("Invalid date; use YYYY-MM-DD")

    with transaction() as (_, cur):
        cur.execute("""SELECT t.slot_id, t.start_time, t.end_time,
                              NOT EXISTS (
                                  SELECT 1 FROM reservation r
                                  WHERE r.room_id = %s AND r.reservation_date = %s
                                    AND r.slot_id = t.slot_id AND r.cancelled_at IS NULL
                              ) AND NOT EXISTS (
                                  SELECT 1 FROM room_closure c
                                  WHERE c.room_id = %s AND c.closure_date = %s
                              ) AS available
                       FROM time_slot t ORDER BY t.start_time""",
                    (room_id, reservation_date, room_id, reservation_date))
        return jsonify(cur.fetchall())


@api.get("/free-rooms")
def free_rooms():
    actor()
    reservation_date, slot_id = request.args.get("date"), request.args.get("slot_id", type=int)
    if not reservation_date or slot_id is None:
        raise ApiError("date and slot_id query parameters are required")
    with transaction() as (_, cur):
        cur.execute("""SELECT r.room_id, r.name, r.capacity, b.name AS building
                       FROM room r JOIN building b USING (building_id)
                       WHERE r.is_active
                         AND NOT EXISTS (SELECT 1 FROM room_closure c
                                         WHERE c.room_id=r.room_id
                                           AND c.closure_date=%s)
                         AND NOT EXISTS (SELECT 1 FROM reservation x
                                         WHERE x.room_id=r.room_id
                                           AND x.reservation_date=%s
                                           AND x.slot_id=%s
                                           AND x.cancelled_at IS NULL)
                       ORDER BY b.name, r.name""",
                    (reservation_date, reservation_date, slot_id))
        return jsonify(cur.fetchall())


@api.get("/reservations")
def list_reservations():
    user = actor()
    only_mine = request.args.get("mine", default="false").lower() == "true"
    with transaction() as (_, cur):
        if only_mine:
            cur.execute("""SELECT r.*, rm.name AS room_name,
                                  t.start_time, t.end_time
                           FROM reservation r
                           JOIN room rm USING (room_id)
                           JOIN time_slot t USING (slot_id)
                           WHERE r.user_id=%s
                           ORDER BY r.reservation_date DESC, t.start_time""",
                        (user["user_id"],))
        else:
            if user["role"] != "admin":
                raise ApiError("Only administrators can list all reservations", 403)
            cur.execute("""SELECT r.*, u.full_name, rm.name AS room_name,
                                  t.start_time, t.end_time
                           FROM reservation r
                           JOIN app_user u USING (user_id)
                           JOIN room rm USING (room_id)
                           JOIN time_slot t USING (slot_id)
                           ORDER BY r.reservation_date DESC, t.start_time""")
        return jsonify(cur.fetchall())


@api.post("/reservations")
def create_reservation():
    user = actor()
    data = request.get_json(silent=True) or {}
    room_id, slot_id, reservation_date = data.get("room_id"), data.get("slot_id"), data.get("reservation_date")
    if room_id is None or slot_id is None or not reservation_date:
        raise ApiError("room_id, slot_id and reservation_date are required")
    try:
        booking_date = date.fromisoformat(reservation_date)
    except ValueError:
        raise ApiError("Invalid reservation_date; use YYYY-MM-DD")
    if booking_date < date.today():
        raise ApiError("Bookings cannot be made for past dates")

    try:
        with transaction() as (conn, cur):
            # Serializes simultaneous quota checks and inserts for this user.
            cur.execute("SELECT role_id FROM app_user WHERE user_id=%s FOR UPDATE",
                        (user["user_id"],))

            cur.execute("""SELECT u.is_active, r.max_active_reservations,
                                  ro.name AS room_name, ro.is_active AS room_active
                           FROM app_user u JOIN role r USING (role_id)
                           JOIN room ro ON ro.room_id=%s
                           WHERE u.user_id=%s""",
                        (room_id, user["user_id"]))
            state = cur.fetchone()
            if not state:
                raise ApiError("Room or user not found", 404)
            if not state["is_active"]:
                raise ApiError("Inactive account", 403)
            if not state["room_active"]:
                raise ApiError("This room is inactive")

            cur.execute("SELECT 1 FROM room_closure WHERE room_id=%s AND closure_date=%s",
                        (room_id, reservation_date))
            if cur.fetchone():
                raise ApiError("The room is closed on this date")

            cur.execute("""SELECT COUNT(*) AS count FROM reservation
                           WHERE user_id=%s AND cancelled_at IS NULL""", (user["user_id"],))
            active_count = cur.fetchone()["count"]
            limit = state["max_active_reservations"]
            if limit is not None and active_count >= limit:
                raise ApiError("Active reservation limit reached")

            cur.execute("""INSERT INTO reservation
                           (user_id, room_id, slot_id, reservation_date)
                           VALUES (%s,%s,%s,%s) RETURNING reservation_id""",
                        (user["user_id"], room_id, slot_id, reservation_date))
            reservation_id = cur.fetchone()["reservation_id"]

            participant_ids = data.get("participants", [])
            for participant_id in set(participant_ids):
                cur.execute("""INSERT INTO reservation_participant
                               (reservation_id, user_id) VALUES (%s,%s)""",
                            (reservation_id, participant_id))
        return jsonify(reservation_id=reservation_id), 201
    except IntegrityError as error:
        if "uq_room_slot" in str(error) or "uq_user_slot" in str(error):
            raise ApiError("This room or user is already booked for that slot")
        raise ApiError("Invalid room, slot or participant")


@api.post("/reservations/<int:reservation_id>/cancel")
def cancel_reservation(reservation_id):
    user = actor()
    data = request.get_json(silent=True) or {}
    reason_label = data.get("reason", "cancelled by user")
    if user["role"] == "admin":
        reason_label = data.get("reason", "cancelled by admin")

    with transaction() as (_, cur):
        cur.execute("""SELECT user_id, cancelled_at FROM reservation
                       WHERE reservation_id=%s""", (reservation_id,))
        reservation = cur.fetchone()
        if not reservation:
            raise ApiError("Reservation not found", 404)
        if reservation["cancelled_at"] is not None:
            raise ApiError("Reservation is already cancelled")
        if reservation["user_id"] != user["user_id"] and user["role"] != "admin":
            raise ApiError("You cannot cancel this reservation", 403)

        cur.execute("SELECT reason_id FROM cancellation_reason WHERE label=%s", (reason_label,))
        reason = cur.fetchone()
        if not reason:
            raise ApiError("Unknown cancellation reason")
        cur.execute("""UPDATE reservation
                       SET cancelled_at=now(), cancelled_by=%s, reason_id=%s
                       WHERE reservation_id=%s AND cancelled_at IS NULL""",
                    (user["user_id"], reason["reason_id"], reservation_id))
    return jsonify(message="Reservation cancelled")


@api.post("/reservations/<int:reservation_id>/restore")
def restore_reservation(reservation_id):
    user = actor()
    require_admin(user)
    try:
        with transaction() as (_, cur):
            cur.execute("""SELECT r.*, u.is_active, ro.is_active AS room_active,
                                  rl.max_active_reservations
                           FROM reservation r
                           JOIN app_user u ON u.user_id=r.user_id
                           JOIN role rl ON rl.role_id=u.role_id
                           JOIN room ro ON ro.room_id=r.room_id
                           WHERE r.reservation_id=%s FOR UPDATE""", (reservation_id,))
            reservation = cur.fetchone()
            if not reservation:
                raise ApiError("Reservation not found", 404)
            if reservation["cancelled_at"] is None:
                raise ApiError("Reservation is already active")
            if not reservation["is_active"] or not reservation["room_active"]:
                raise ApiError("User or room is inactive")
            if reservation["reservation_date"] < date.today():
                raise ApiError("Cannot restore a booking in the past")

            cur.execute("""SELECT 1 FROM room_closure
                           WHERE room_id=%s AND closure_date=%s""",
                        (reservation["room_id"], reservation["reservation_date"]))
            if cur.fetchone():
                raise ApiError("Cannot restore: room is closed on that date")

            limit = reservation["max_active_reservations"]
            if limit is not None:
                cur.execute("""SELECT COUNT(*) AS count FROM reservation
                               WHERE user_id=%s AND cancelled_at IS NULL""",
                            (reservation["user_id"],))
                if cur.fetchone()["count"] >= limit:
                    raise ApiError("Cannot restore: active reservation limit reached")

            cur.execute("""UPDATE reservation
                           SET cancelled_at=NULL, cancelled_by=NULL, reason_id=NULL
                           WHERE reservation_id=%s AND cancelled_at IS NOT NULL""",
                        (reservation_id,))
        return jsonify(message="Reservation restored")
    except IntegrityError:
        raise ApiError("This room or user has been booked for that slot")


@api.post("/rooms/<int:room_id>/closures")
def close_room(room_id):
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    closure_date, reason = data.get("closure_date"), data.get("reason")
    if not closure_date:
        raise ApiError("closure_date is required")
    try:
        date.fromisoformat(closure_date)
    except ValueError:
        raise ApiError("Invalid closure_date; use YYYY-MM-DD")

    with transaction() as (_, cur):
        cur.execute("SELECT room_id FROM room WHERE room_id=%s", (room_id,))
        if not cur.fetchone():
            raise ApiError("Room not found", 404)
        cur.execute("""INSERT INTO room_closure (room_id, closure_date, reason)
                       VALUES (%s,%s,%s)""", (room_id, closure_date, reason))
        cur.execute("""SELECT reason_id FROM cancellation_reason
                       WHERE label='room closed'""")
        reason_id = cur.fetchone()["reason_id"]
        cur.execute("""UPDATE reservation
                       SET cancelled_at=now(), cancelled_by=%s, reason_id=%s
                       WHERE room_id=%s AND reservation_date=%s
                         AND cancelled_at IS NULL""",
                    (user["user_id"], reason_id, room_id, closure_date))
    return jsonify(message="Room closed and affected reservations cancelled")
