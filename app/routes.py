import os
from datetime import date, datetime, timedelta, timezone

import bcrypt
import jwt
from flask import Blueprint, jsonify, request
from psycopg import DataError, IntegrityError

from .db import transaction

api = Blueprint("api", __name__, url_prefix="/api")

TOKEN_LIFETIME = timedelta(hours=8)


def jwt_secret():
    secret = os.environ.get("JWT_SECRET")
    if not secret:
        raise RuntimeError("JWT_SECRET is not set in .env")
    return secret


class ApiError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


@api.errorhandler(ApiError)
def handle_api_error(error):
    return jsonify(error=error.message), error.status


@api.errorhandler(IntegrityError)
def handle_database_integrity_error(error):
    return jsonify(error="Duplicate or invalid database value", detail=str(error)), 409


def actor():
    header = request.headers.get("Authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise ApiError("Missing bearer token (log in with POST /api/login)", 401)
    try:
        payload = jwt.decode(token, jwt_secret(), algorithms=["HS256"])
    except jwt.ExpiredSignatureError:
        raise ApiError("Token expired, log in again", 401)
    except jwt.InvalidTokenError:
        raise ApiError("Invalid token", 401)
    with transaction() as (_, cur):
        cur.execute("""SELECT u.user_id, u.full_name, u.is_active,
                              r.label AS role
                       FROM app_user u JOIN role r USING (role_id)
                       WHERE u.user_id = %s""", (payload["sub"],))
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
    token = jwt.encode(
        {"sub": user["user_id"], "exp": datetime.now(timezone.utc) + TOKEN_LIFETIME},
        jwt_secret(), algorithm="HS256")
    return jsonify(token=token, user_id=user["user_id"],
                   full_name=user["full_name"], role=user["role"])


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


# Reference data

@api.get("/roles")
def roles():
    actor()
    with transaction() as (_, cur):
        cur.execute("SELECT role_id, label, max_active_reservations FROM role ORDER BY role_id")
        return jsonify(cur.fetchall())


@api.get("/buildings")
def buildings():
    actor()
    with transaction() as (_, cur):
        cur.execute("SELECT * FROM building ORDER BY name")
        return jsonify(cur.fetchall())


@api.get("/room-types")
def room_types():
    actor()
    with transaction() as (_, cur):
        cur.execute("SELECT * FROM room_type ORDER BY label")
        return jsonify(cur.fetchall())


@api.get("/facilities")
def facilities():
    actor()
    with transaction() as (_, cur):
        cur.execute("SELECT * FROM facility ORDER BY label")
        return jsonify(cur.fetchall())


@api.get("/cancellation-reasons")
def cancellation_reasons():
    actor()
    with transaction() as (_, cur):
        cur.execute("SELECT * FROM cancellation_reason ORDER BY label")
        return jsonify(cur.fetchall())


@api.get("/closures")
def closures():
    actor()
    with transaction() as (_, cur):
        cur.execute("""SELECT c.closure_id, c.room_id, r.name AS room_name,
                              b.name AS building_name, c.closure_date, c.reason
                       FROM room_closure c
                       JOIN room r USING (room_id)
                       JOIN building b USING (building_id)
                       ORDER BY c.closure_date DESC, b.name, r.name""")
        return jsonify(cur.fetchall())


@api.delete("/closures/<int:closure_id>")
def delete_closure(closure_id):
    user = actor()
    require_admin(user)
    with transaction() as (_, cur):
        cur.execute("DELETE FROM room_closure WHERE closure_id=%s RETURNING closure_id",
                    (closure_id,))
        deleted = cur.fetchone()
        if not deleted:
            raise ApiError("Closure not found", 404)
    return jsonify(message="Closure removed")


# Users

@api.get("/users/me")
def current_user():
    user = actor()
    with transaction() as (_, cur):
        cur.execute("""SELECT u.user_id, u.full_name, u.email, u.role_id,
                              r.label AS role, u.department_id, d.name AS department,
                              u.is_active
                       FROM app_user u JOIN role r USING (role_id)
                       LEFT JOIN department d USING (department_id)
                       WHERE u.user_id=%s""", (user["user_id"],))
        return jsonify(cur.fetchone())


@api.get("/users")
def users():
    user = actor()
    require_admin(user)
    with transaction() as (_, cur):
        cur.execute("""SELECT u.user_id, u.full_name, u.email, u.role_id,
                              r.label AS role, u.department_id, d.name AS department,
                              u.is_active
                       FROM app_user u JOIN role r USING (role_id)
                       LEFT JOIN department d USING (department_id)
                       ORDER BY u.user_id""")
        return jsonify(cur.fetchall())


@api.post("/users")
def create_user():
    admin = actor()
    require_admin(admin)
    data = request.get_json(silent=True) or {}
    required = ("user_id", "full_name", "email", "password", "role_id")
    if any(not data.get(key) for key in required):
        raise ApiError("user_id, full_name, email, password and role_id are required")

    password_hash = bcrypt.hashpw(data["password"].encode(), bcrypt.gensalt()).decode()
    with transaction() as (_, cur):
        cur.execute("""INSERT INTO app_user
                       (user_id, full_name, email, password_hash, role_id,
                        department_id, is_active)
                       VALUES (%s,%s,%s,%s,%s,%s,%s)""",
                    (data["user_id"], data["full_name"], data["email"], password_hash,
                     data["role_id"], data.get("department_id"),
                     data.get("is_active", True)))
    return jsonify(user_id=data["user_id"]), 201


@api.put("/users/<user_id>")
def update_user(user_id):
    admin = actor()
    require_admin(admin)
    data = request.get_json(silent=True) or {}
    with transaction() as (_, cur):
        cur.execute("SELECT user_id FROM app_user WHERE user_id=%s", (user_id,))
        if not cur.fetchone():
            raise ApiError("User not found", 404)

        password_hash = None
        if data.get("password"):
            password_hash = bcrypt.hashpw(data["password"].encode(), bcrypt.gensalt()).decode()

        cur.execute("""UPDATE app_user SET
                       full_name=COALESCE(%s, full_name),
                       email=COALESCE(%s, email),
                       password_hash=COALESCE(%s, password_hash),
                       role_id=COALESCE(%s, role_id),
                       department_id=CASE WHEN %s THEN %s ELSE department_id END,
                       is_active=COALESCE(%s, is_active)
                       WHERE user_id=%s""",
                    (data.get("full_name"), data.get("email"), password_hash,
                     data.get("role_id"), "department_id" in data,
                     data.get("department_id"), data.get("is_active"), user_id))
    return jsonify(message="User updated")


# Departments and lookup tables

@api.post("/departments")
def create_department():
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    if not data.get("name"):
        raise ApiError("name is required")
    with transaction() as (_, cur):
        cur.execute("INSERT INTO department (name) VALUES (%s) RETURNING department_id",
                    (data["name"],))
        department_id = cur.fetchone()["department_id"]
    return jsonify(department_id=department_id), 201


@api.put("/departments/<int:department_id>")
def update_department(department_id):
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    if not data.get("name"):
        raise ApiError("name is required")
    with transaction() as (_, cur):
        cur.execute("UPDATE department SET name=%s WHERE department_id=%s RETURNING department_id",
                    (data["name"], department_id))
        if not cur.fetchone():
            raise ApiError("Department not found", 404)
    return jsonify(message="Department updated")


@api.post("/buildings")
def create_building():
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    if not data.get("name"):
        raise ApiError("name is required")
    with transaction() as (_, cur):
        cur.execute("INSERT INTO building (name,address) VALUES (%s,%s) RETURNING building_id",
                    (data["name"], data.get("address")))
        building_id = cur.fetchone()["building_id"]
    return jsonify(building_id=building_id), 201


@api.put("/buildings/<int:building_id>")
def update_building(building_id):
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    with transaction() as (_, cur):
        cur.execute("""UPDATE building SET
                       name=COALESCE(%s,name), address=COALESCE(%s,address)
                       WHERE building_id=%s RETURNING building_id""",
                    (data.get("name"), data.get("address"), building_id))
        if not cur.fetchone():
            raise ApiError("Building not found", 404)
    return jsonify(message="Building updated")


@api.post("/room-types")
def create_room_type():
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    if not data.get("label"):
        raise ApiError("label is required")
    with transaction() as (_, cur):
        cur.execute("INSERT INTO room_type (label) VALUES (%s) RETURNING room_type_id",
                    (data["label"],))
        room_type_id = cur.fetchone()["room_type_id"]
    return jsonify(room_type_id=room_type_id), 201


@api.put("/room-types/<int:room_type_id>")
def update_room_type(room_type_id):
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    if not data.get("label"):
        raise ApiError("label is required")
    with transaction() as (_, cur):
        cur.execute("UPDATE room_type SET label=%s WHERE room_type_id=%s RETURNING room_type_id",
                    (data["label"], room_type_id))
        if not cur.fetchone():
            raise ApiError("Room type not found", 404)
    return jsonify(message="Room type updated")


@api.post("/facilities")
def create_facility():
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    if not data.get("label"):
        raise ApiError("label is required")
    with transaction() as (_, cur):
        cur.execute("INSERT INTO facility (label) VALUES (%s) RETURNING facility_id",
                    (data["label"],))
        facility_id = cur.fetchone()["facility_id"]
    return jsonify(facility_id=facility_id), 201


@api.put("/facilities/<int:facility_id>")
def update_facility(facility_id):
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    if not data.get("label"):
        raise ApiError("label is required")
    with transaction() as (_, cur):
        cur.execute("UPDATE facility SET label=%s WHERE facility_id=%s RETURNING facility_id",
                    (data["label"], facility_id))
        if not cur.fetchone():
            raise ApiError("Facility not found", 404)
    return jsonify(message="Facility updated")


@api.post("/cancellation-reasons")
def create_cancellation_reason():
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    if not data.get("label"):
        raise ApiError("label is required")
    with transaction() as (_, cur):
        cur.execute("INSERT INTO cancellation_reason (label) VALUES (%s) RETURNING reason_id",
                    (data["label"],))
        reason_id = cur.fetchone()["reason_id"]
    return jsonify(reason_id=reason_id), 201


@api.put("/slots/<int:slot_id>")
def update_slot(slot_id):
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    with transaction() as (_, cur):
        cur.execute("""UPDATE time_slot SET
                       start_time=COALESCE(%s,start_time),
                       end_time=COALESCE(%s,end_time)
                       WHERE slot_id=%s RETURNING slot_id""",
                    (data.get("start_time"), data.get("end_time"), slot_id))
        if not cur.fetchone():
            raise ApiError("Time slot not found", 404)
    return jsonify(message="Time slot updated")


@api.put("/roles/<int:role_id>")
def update_role(role_id):
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    with transaction() as (_, cur):
        cur.execute("""UPDATE role SET
                       label=COALESCE(%s,label),
                       max_active_reservations=CASE
                           WHEN %s THEN %s
                           ELSE max_active_reservations
                       END
                       WHERE role_id=%s RETURNING role_id""",
                    (data.get("label"), "max_active_reservations" in data,
                     data.get("max_active_reservations"), role_id))
        if not cur.fetchone():
            raise ApiError("Role not found", 404)
    return jsonify(message="Role updated")


# Rooms

@api.post("/rooms")
def create_room():
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    required = ("building_id", "room_type_id", "name", "capacity")
    if any(data.get(field) is None for field in required):
        raise ApiError("building_id, room_type_id, name and capacity are required")
    try:
        with transaction() as (_, cur):
            cur.execute("""INSERT INTO room (building_id, room_type_id, name, floor, capacity)
                           VALUES (%s,%s,%s,%s,%s) RETURNING room_id""",
                        (data["building_id"], data["room_type_id"], data["name"],
                         data.get("floor"), data["capacity"]))
            room_id = cur.fetchone()["room_id"]
    except IntegrityError as error:
        if "room_building_id_name_key" in str(error):
            raise ApiError("A room with this name already exists in this building", 409)
        raise ApiError("Invalid building, room type or capacity")
    return jsonify(room_id=room_id), 201


@api.put("/rooms/<int:room_id>")
def update_room(room_id):
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    try:
        with transaction() as (_, cur):
            cur.execute("""UPDATE room SET
                           building_id=COALESCE(%s,building_id),
                           room_type_id=COALESCE(%s,room_type_id),
                           name=COALESCE(%s,name),
                           floor=CASE WHEN %s THEN %s ELSE floor END,
                           capacity=COALESCE(%s,capacity),
                           is_active=COALESCE(%s,is_active)
                           WHERE room_id=%s RETURNING room_id""",
                        (data.get("building_id"), data.get("room_type_id"), data.get("name"),
                         "floor" in data, data.get("floor"), data.get("capacity"),
                         data.get("is_active"), room_id))
            if not cur.fetchone():
                raise ApiError("Room not found", 404)
    except IntegrityError as error:
        if "room_building_id_name_key" in str(error):
            raise ApiError("A room with this name already exists in this building", 409)
        raise ApiError("Invalid building, room type or capacity")
    return jsonify(message="Room updated")


@api.get("/rooms/<int:room_id>/facilities")
def list_room_facilities(room_id):
    actor()
    with transaction() as (_, cur):
        cur.execute("SELECT 1 FROM room WHERE room_id=%s", (room_id,))
        if not cur.fetchone():
            raise ApiError("Room not found", 404)
        cur.execute("""SELECT f.facility_id, f.label, rf.quantity
                       FROM room_facility rf JOIN facility f USING (facility_id)
                       WHERE rf.room_id=%s ORDER BY f.label""", (room_id,))
        return jsonify(cur.fetchall())


@api.put("/rooms/<int:room_id>/facilities")
def set_room_facilities(room_id):
    """Replaces the whole facility list. Body: {"facilities": [{"facility_id": 1, "quantity": 2}]}"""
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    items = data.get("facilities")
    if not isinstance(items, list):
        raise ApiError("facilities must be a list of {facility_id, quantity}")
    rows = {}
    for item in items:
        if not isinstance(item, dict) or item.get("facility_id") is None:
            raise ApiError("Each facility needs a facility_id")
        rows[item["facility_id"]] = item.get("quantity", 1)
    try:
        with transaction() as (_, cur):
            cur.execute("SELECT 1 FROM room WHERE room_id=%s", (room_id,))
            if not cur.fetchone():
                raise ApiError("Room not found", 404)
            cur.execute("DELETE FROM room_facility WHERE room_id=%s", (room_id,))
            for facility_id, quantity in rows.items():
                cur.execute("""INSERT INTO room_facility (room_id, facility_id, quantity)
                               VALUES (%s,%s,%s)""", (room_id, facility_id, quantity))
    except IntegrityError:
        raise ApiError("Unknown facility or invalid quantity")
    return jsonify(message="Room facilities updated")


# Time slots

@api.post("/slots")
def create_slot():
    user = actor()
    require_admin(user)
    data = request.get_json(silent=True) or {}
    if not data.get("start_time") or not data.get("end_time"):
        raise ApiError("start_time and end_time are required (HH:MM)")
    try:
        with transaction() as (_, cur):
            cur.execute("""INSERT INTO time_slot (start_time, end_time)
                           VALUES (%s,%s) RETURNING slot_id""",
                        (data["start_time"], data["end_time"]))
            slot_id = cur.fetchone()["slot_id"]
    except IntegrityError:
        raise ApiError("A slot with this start time already exists, or end_time is not after start_time", 409)
    except DataError:
        raise ApiError("Invalid time; use HH:MM")
    return jsonify(slot_id=slot_id), 201


# Reservation participants

def load_reservation(cur, reservation_id):
    cur.execute("""SELECT reservation_id, user_id, cancelled_at FROM reservation
                   WHERE reservation_id=%s""", (reservation_id,))
    reservation = cur.fetchone()
    if not reservation:
        raise ApiError("Reservation not found", 404)
    return reservation


def require_owner_or_admin(user, reservation):
    if reservation["user_id"] != user["user_id"] and user["role"] != "admin":
        raise ApiError("Only the owner or an administrator can change participants", 403)


@api.get("/reservations/<int:reservation_id>/participants")
def list_participants(reservation_id):
    user = actor()
    with transaction() as (_, cur):
        reservation = load_reservation(cur, reservation_id)
        cur.execute("""SELECT 1 FROM reservation_participant
                       WHERE reservation_id=%s AND user_id=%s""",
                    (reservation_id, user["user_id"]))
        is_participant = cur.fetchone() is not None
        if (reservation["user_id"] != user["user_id"] and not is_participant
                and user["role"] != "admin"):
            raise ApiError("Access denied", 403)
        cur.execute("""SELECT u.user_id, u.full_name
                       FROM reservation_participant p JOIN app_user u USING (user_id)
                       WHERE p.reservation_id=%s ORDER BY u.full_name""", (reservation_id,))
        return jsonify(cur.fetchall())


@api.post("/reservations/<int:reservation_id>/participants")
def add_participant(reservation_id):
    user = actor()
    data = request.get_json(silent=True) or {}
    participant_id = data.get("user_id")
    if not participant_id:
        raise ApiError("user_id is required")
    try:
        with transaction() as (_, cur):
            reservation = load_reservation(cur, reservation_id)
            require_owner_or_admin(user, reservation)
            if reservation["cancelled_at"] is not None:
                raise ApiError("The reservation is cancelled")
            cur.execute("""INSERT INTO reservation_participant (reservation_id, user_id)
                           VALUES (%s,%s)""", (reservation_id, participant_id))
    except IntegrityError as error:
        if "reservation_participant_pkey" in str(error):
            raise ApiError("Already a participant", 409)
        raise ApiError("Unknown user", 404)
    return jsonify(message="Participant added"), 201


@api.delete("/reservations/<int:reservation_id>/participants/<participant_id>")
def remove_participant(reservation_id, participant_id):
    user = actor()
    with transaction() as (_, cur):
        reservation = load_reservation(cur, reservation_id)
        if participant_id != user["user_id"]:  # anyone may leave a reservation
            require_owner_or_admin(user, reservation)
        cur.execute("""DELETE FROM reservation_participant
                       WHERE reservation_id=%s AND user_id=%s RETURNING user_id""",
                    (reservation_id, participant_id))
        if not cur.fetchone():
            raise ApiError("Participant not found", 404)
    return jsonify(message="Participant removed")
