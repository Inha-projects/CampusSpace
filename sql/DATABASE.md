# CampusSpace: Database Documentation

## 1. Purpose

CampusSpace is a study room reservation system for a university campus. The database stores the people who may book, the rooms and their equipment, and the bookings (with their cancellation history). It must guarantee that a room is never double-booked and that a person is never in two places at once, and it must keep a full history of what happened to every booking.

This document covers **only the database design**: how it is built, why, which rules it enforces itself, and which rules it cannot enforce and must therefore be enforced by whatever program uses it.

### Requirements the database must serve

1. A room has **at most one active booking** per date and one-hour slot.
2. A person has **at most one active booking** per date and slot.
3. The number of **active bookings per person is limited by role**: student 3, professor 10, admin unlimited.
4. A **closed room** cannot be booked on its closure day, and its existing bookings that day are cancelled.
5. **Cancelled bookings are kept** (who cancelled, when, why) rather than deleted, and can be restored.
6. Invited participants are **non-binding**: a person may be invited to several bookings at the same slot.

### Design constraints

- **PostgreSQL**, with no database roles, functions or triggers (not covered in the course). Everything is expressed with tables, keys, CHECKs and indexes.
- **Fixed one-hour slots**, no arbitrary durations.
- Permissions are data, not SQL rights: each user has a `role` row, and the program using the database decides what each role may do.

## 2. Database overview

13 tables, all in third normal form (3NF), in four groups:

| Group | Tables |
|---|---|
| Users | `department`, `role`, `app_user` |
| Rooms | `building`, `room_type`, `facility`, `room`, `room_facility`, `room_closure` |
| Reference for bookings | `time_slot`, `cancellation_reason` |
| Bookings | `reservation`, `reservation_participant` |

### Entity-relationship diagram

Relationships only (columns are listed table by table in section 3). Read `A ||--o{ B` as "one A has many B". A circle (`|o`) means the link is optional.

```mermaid
erDiagram
    role ||--o{ app_user : "has"
    department |o--o{ app_user : "groups"
    building ||--o{ room : "contains"
    room_type ||--o{ room : "classifies"
    room ||--o{ room_facility : "equipped with"
    facility ||--o{ room_facility : "provided in"
    room ||--o{ room_closure : "closed on"
    app_user ||--o{ reservation : "books"
    app_user |o--o{ reservation : "cancels"
    room ||--o{ reservation : "hosts"
    time_slot ||--o{ reservation : "occupies"
    cancellation_reason |o--o{ reservation : "explains"
    reservation ||--o{ reservation_participant : "invites"
    app_user ||--o{ reservation_participant : "is invited"
```

`reservation` is the center of the schema. It links a person, a room and a time slot on a date.

## 3. Tables

Notation: **PK** primary key, **FK** foreign key, **UK** unique. Every foreign key has no `ON DELETE` clause, so PostgreSQL's default applies: deleting a row that is still referenced is refused (see decision 11 in section 6).

### Users

**`department`**: the departments people belong to.

| Column | Notes |
|---|---|
| `department_id` | PK, generated |
| `name` | UK |

**`role`**: the three roles and their booking limit. Putting the limit in data (not in code) means changing a limit is a one-row update.

| Column | Notes |
|---|---|
| `role_id` | PK, generated |
| `label` | UK. `student`, `professor`, `admin` |
| `max_active_reservations` | Must be > 0. **NULL means unlimited**. Values: 3, 10, NULL |

**`app_user`**: everyone who can log in.

| Column | Notes |
|---|---|
| `user_id` | PK, `VARCHAR(20)`. This is the **login ID** itself (the student/staff number), so it is given, not generated |
| `full_name` | |
| `email` | UK |
| `password_hash` | Only a hash is ever stored, never the password |
| `role_id` | FK to `role`, required |
| `department_id` | FK to `department`, optional (admins may have none) |
| `is_active` | Default true. A deactivated account cannot log in but keeps its history |

### Rooms

**`building`**: `building_id` (PK), `name` (UK), `address`.

**`room_type`**: `room_type_id` (PK), `label` (UK). For example study room, project room, meeting room.

**`facility`**: `facility_id` (PK), `label` (UK). For example whiteboard, projector, video conferencing.

**`room`**

| Column | Notes |
|---|---|
| `room_id` | PK, generated |
| `building_id` | FK to `building`, required |
| `room_type_id` | FK to `room_type`, required |
| `name` | Unique **within a building** (`UNIQUE (building_id, name)`), so two buildings can both have a room "101" |
| `floor` | Optional |
| `capacity` | Must be > 0 |
| `is_active` | Default true. A deactivated room is no longer bookable but its old bookings stay valid |

**`room_facility`**: which equipment a room has (many-to-many between `room` and `facility`).

| Column | Notes |
|---|---|
| `room_id`, `facility_id` | Composite PK, both FKs |
| `quantity` | Default 1, must be > 0 (for example 2 whiteboards) |

**`room_closure`**: days when a room is closed (maintenance, exams).

| Column | Notes |
|---|---|
| `closure_id` | PK, generated |
| `room_id` | FK to `room` |
| `closure_date` | |
| `reason` | Free text, optional |
| | `UNIQUE (room_id, closure_date)`: a room is closed at most once per day |

### Bookings

**`time_slot`**: the fixed one-hour slots of a day.

| Column | Notes |
|---|---|
| `slot_id` | PK, generated |
| `start_time` | UK |
| `end_time` | Must be after `start_time` |

**`cancellation_reason`**: `reason_id` (PK), `label` (UK). Seeded with `cancelled by user`, `room closed`, `cancelled by admin`.

**`reservation`**: one booking of one room for one slot on one date.

| Column | Notes |
|---|---|
| `reservation_id` | PK, generated |
| `user_id` | FK to `app_user`: who booked |
| `room_id` | FK to `room` |
| `slot_id` | FK to `time_slot` |
| `reservation_date` | |
| `created_at` | Default now |
| `cancelled_at` | **NULL = the booking is active.** Set when cancelled |
| `cancelled_by` | FK to `app_user`: who cancelled (optional) |
| `reason_id` | FK to `cancellation_reason` (optional) |

Two rules protect this table:

- A CHECK: `cancelled_by` and `reason_id` may only be filled if `cancelled_at` is filled.
- Two partial unique indexes (see section 4).

**`reservation_participant`**: the people invited to a booking.

| Column | Notes |
|---|---|
| `reservation_id`, `user_id` | Composite PK, both FKs |

Participants stay in place when a booking is cancelled, so a restore brings everything back.

## 4. What the database enforces by itself

| Rule | Mechanism |
|---|---|
| No duplicate identity (login ID, email, label, name) | `PRIMARY KEY` / `UNIQUE` |
| Every reference points to something that exists | Foreign keys everywhere |
| No negative or zero quantities, capacities or limits | `CHECK (... > 0)` |
| A slot ends after it starts | `CHECK (end_time > start_time)` |
| Cancellation details only on cancelled bookings | `CHECK (cancelled_at IS NOT NULL OR (cancelled_by IS NULL AND reason_id IS NULL))` |
| A room closes only once per day | `UNIQUE (room_id, closure_date)` |
| **One active booking per room, date and slot** | Partial unique index `uq_room_slot` |
| **One active booking per person, date and slot** | Partial unique index `uq_user_slot` |

The two partial indexes are the most important rules of the project:

```sql
CREATE UNIQUE INDEX uq_room_slot
    ON reservation (room_id, reservation_date, slot_id)
    WHERE cancelled_at IS NULL;

CREATE UNIQUE INDEX uq_user_slot
    ON reservation (user_id, reservation_date, slot_id)
    WHERE cancelled_at IS NULL;
```

The `WHERE cancelled_at IS NULL` part makes them apply to **active bookings only**. Cancelled rows are ignored, so a freed slot can be booked again while the cancelled booking stays in the history. A plain `UNIQUE` constraint could not do this. Even if two requests arrive at the same moment, the database lets only one through, and the second insert fails with a unique violation.

## 5. What the database cannot enforce

These rules involve several rows, other tables, time, or identity, which CHECK constraints and unique indexes cannot see. Without triggers they must be guaranteed by the program that writes to the database. Each one is a **contract**: if the program skips it, the database will accept inconsistent data.

| Rule | Why the database cannot do it | What the program must do |
|---|---|---|
| **Booking limit per role** | Needs a count across rows compared with a value in another table (`role.max_active_reservations`) | Count the user's active bookings before inserting. Two simultaneous requests can both pass the count, so the check and the insert must be serialized per user (for example by locking the user's row in a transaction) |
| **No booking on a closed room** | A CHECK cannot look at `room_closure` | Check `room_closure` before inserting a booking |
| **No booking on inactive rooms or by inactive users** | Same: depends on another table's `is_active` | Check the flags before inserting |
| **Closing a room cancels that day's bookings** | Two writes in two tables must stay in step | Insert the closure and cancel the affected bookings (reason `room closed`) in one transaction |
| **Restoring a cancelled booking** | The quota and closure rules above apply again | Re-run the limit and closure checks first. The unique indexes already refuse the restore if the slot was taken meanwhile |
| **Dates in the past** | A CHECK must stay true forever for a stored row, and "in the past" changes with time | Refuse bookings for past dates (and decide whether past bookings still count toward the limit) |
| **Participants vs capacity** | Needs a count compared with `room.capacity` | Compare if desired; the schema does not |
| **Who may perform an action** | No SQL roles are used | Read `app_user.role_id` and allow or refuse each action |
| **Password verification** | Only a hash is stored | Compare the entered password with `password_hash` |
| **`cancelled_by` must be a legitimate actor** | The schema only checks it is an existing user | Set it to the user who actually performed the cancellation |

What the database *does* guarantee in all these cases is that the worst outcomes are impossible: a double booking of a room or a person is refused by the unique indexes whatever the program does.

## 6. Design decisions and why

1. **Generated integer ids** (`GENERATED ALWAYS AS IDENTITY`) for tables without a natural key. `ALWAYS` refuses manually supplied ids, which protects against id collisions. `app_user.user_id` is the exception: the login ID is already unique and meaningful.
2. **Lookup tables instead of repeated text.** A booking stores `slot_id`, not "08:00-09:00"; a room stores `building_id`, not the building name and address. This is what 3NF requires, and it means a name is corrected in one place.
3. **Booking limits stored in `role`**, not hard-coded. `NULL` means unlimited, which is clearer than an artificial large number.
4. **Fixed `time_slot` table.** Fixed one-hour slots make "one room, one booking per slot" a simple unique index. Free time ranges would need overlap checks that a plain index cannot do. The cost is that durations other than one hour are not possible.
5. **Cancel, never delete.** A cancelled booking keeps its row, with who, when and why. This gives a full history and makes restoring trivial.
6. **`cancelled_at` instead of a `status` column.** An earlier version had `status = 'booked' | 'cancelled'` next to `cancelled_at`, but the two said the same thing (cancelled exactly when `cancelled_at` is set). Storing it twice is redundancy and needs a CHECK to keep it consistent. Keeping only `cancelled_at` removes it, and the date is useful information in itself.
7. **Partial unique indexes** (section 4) rather than a unique constraint over all rows, so cancelled bookings never block a slot.
8. **Participants in their own table.** A booking can have any number of invited people, which cannot be stored in one column (1NF). They are non-binding invitations, so no uniqueness is enforced between bookings.
9. **Closures in their own table**, per room and per day, with a short reason. It can be queried with a simple join when someone looks for free rooms.
10. **`is_active` flags** on users and rooms instead of deletion, so history stays valid.
11. **No `ON DELETE` actions.** PostgreSQL's default refuses to delete a row that is still referenced, so nothing disappears silently. To remove a room or an account from use, deactivate it.
12. **Rights as data, not SQL roles.** `role` in `app_user` records what each person is; interpreting it is left to the program (section 5).

## 7. Normalization summary

Starting point: a single wide table with one row per booking, repeating the user's name, email, role and limit, the room's name, building, address, type, capacity, the list of facilities, the slot's times, the list of participants and the cancellation details.

| Step | Problem found | Fix |
|---|---|---|
| **1NF** | Lists in one cell (facilities, participants) | One row per item: `room_facility`, `reservation_participant` |
| **2NF** | In a table keyed by (room, facility), attributes that depend on only one part, such as the facility's label | The label lives in `facility`; `room_facility` keeps only `quantity` |
| **3NF** | Indirect dependencies: user to role to limit; room to building to address; slot to end time; reason to label | Separate tables `role`, `building`, `time_slot`, `cancellation_reason`, referenced by id |

Check of the final schema: in every table, each non-key column depends on the key, the whole key and nothing but the key. `time_slot` is even in BCNF: `start_time` and `end_time` each identify the slot, so both are candidate keys.

## 8. Example queries

Free rooms for a date and slot (not closed, not already booked):

```sql
SELECT r.room_id, r.name, r.capacity
FROM room r
WHERE r.is_active
  AND NOT EXISTS (SELECT 1 FROM room_closure c
                  WHERE c.room_id = r.room_id AND c.closure_date = :date)
  AND NOT EXISTS (SELECT 1 FROM reservation x
                  WHERE x.room_id = r.room_id AND x.reservation_date = :date
                    AND x.slot_id = :slot AND x.cancelled_at IS NULL)
ORDER BY r.name;
```

Active bookings of a user and their limit:

```sql
SELECT COUNT(*) AS active,
       ro.max_active_reservations AS max_allowed
FROM app_user u
JOIN role ro USING (role_id)
LEFT JOIN reservation x ON x.user_id = u.user_id AND x.cancelled_at IS NULL
WHERE u.user_id = :user
GROUP BY ro.max_active_reservations;
```

Cancel a booking:

```sql
UPDATE reservation
SET cancelled_at = now(),
    cancelled_by = :actor,
    reason_id = (SELECT reason_id FROM cancellation_reason WHERE label = 'cancelled by user')
WHERE reservation_id = :id AND cancelled_at IS NULL;
```

Close a room for a day (run both statements in one transaction):

```sql
INSERT INTO room_closure (room_id, closure_date, reason) VALUES (:room, :date, :why);

UPDATE reservation
SET cancelled_at = now(),
    cancelled_by = :admin,
    reason_id = (SELECT reason_id FROM cancellation_reason WHERE label = 'room closed')
WHERE room_id = :room AND reservation_date = :date AND cancelled_at IS NULL;
```

Restore a booking (fails with a unique-index error if the slot was taken meanwhile):

```sql
UPDATE reservation
SET cancelled_at = NULL, cancelled_by = NULL, reason_id = NULL
WHERE reservation_id = :id AND cancelled_at IS NOT NULL;
```

Usage per room:

```sql
SELECT r.name, COUNT(x.reservation_id) AS bookings
FROM room r
LEFT JOIN reservation x ON x.room_id = r.room_id AND x.cancelled_at IS NULL
GROUP BY r.room_id, r.name
ORDER BY bookings DESC;
```

## 9. Building the database

| File | Content |
|---|---|
| `tables.sql` | The 13 tables with their keys and CHECK constraints |
| `seed.sql` | The three roles with their limits, and the three cancellation reasons |
| `constraints.sql` | The two partial unique indexes |
| `seed_mock.py` | Mock data for testing (deliberately includes edge cases such as a user at their limit, a cancelled booking, a closed room) |

```bash
createdb campusspace
psql -d campusspace -f tables.sql -f seed.sql -f constraints.sql
python seed_mock.py
```

The order matters: tables, then the rows they depend on, then the indexes. To start over: `dropdb campusspace && createdb campusspace`. `time_slot` is not filled by `seed.sql`; the mock script fills it with 08:00 to 20:00.

## 10. Open points

- **Slot hours** are only defined by the mock data (08:00 to 20:00); the schema accepts any set of slots.
- **What counts as "active" for the limit.** Any booking with `cancelled_at IS NULL`, including past ones. If past bookings should stop counting, the counting rule must filter on the date.
- **Past dates** are not refused by the database (section 5).
- **Capacity vs participants** is not checked.
- **Overlapping invitations** are allowed on purpose (requirement 6).
