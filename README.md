# CampusSpace

Here is the link to the ERD (Entity-Relationship Diagram): https://miro.com/app/board/uXjVEQOyUiw=/?share_link_id=592152125121

## Setup

### 1. Requirements

- **PostgreSQL** must be installed on your computer, and the server must be **running** before you use any of the commands below (otherwise `psql` fails with `connection to server ... failed`). Check your platform's PostgreSQL documentation to install it and start the service.
- **Python 3** with **pip**, used by the sample-data script (step 6) and the backend API. Check with `python --version` and `python -m pip --version`.

### 2. Choose your database settings

Pick the values you want for your database. They are used first to create the role and the database (step 3), then written in `.env` (step 4), so they must be the same in both places.

| Setting | Meaning | Example |
|---|---|---|
| `DB_NAME` | database name | `campusspace` |
| `DB_USER` | role used by the scripts and the application | `campusspace_app` |
| `DB_PASSWORD` | password of that role | pick your own |
| `DB_HOST` / `DB_PORT` | where the server runs | `localhost` / `5432` |

### 3. Create the role and the database

Run these as the PostgreSQL admin user (`postgres` on most Linux installs), replacing the values with the ones chosen in step 2:

```bash
sudo -iu postgres createuser <DB_USER> --pwprompt
sudo -iu postgres createdb <DB_NAME> -O <DB_USER>
```

The role owns the database, so it can create and use the tables without being a superuser. The application will connect with this same role.

### 4. Create the `.env`

Copy `.env.example` to `.env` and fill it with the same values:

```
DB_HOST=localhost
DB_PORT=5432
DB_NAME=<DB_NAME>
DB_USER=<DB_USER>
DB_PASSWORD=<DB_PASSWORD>
DB_URL=postgresql://${DB_USER}:${DB_PASSWORD}@${DB_HOST}:${DB_PORT}/${DB_NAME}
JWT_SECRET=<random string>
```

`DB_URL` is built from the other variables, so leave that line as it is. `JWT_SECRET` is only needed by the API (any long random string). `.env` is git-ignored: never commit it.

### 5. Build the database

Run the SQL **as the role created in step 3** (not as another user), otherwise the tables belong to someone else and the application cannot use them. From the `sql/` folder:

```bash
cd sql
set -a; . ../.env; set +a      # load the variables from .env
psql "$DB_URL" -f run_all.sql
```

`run_all.sql` includes the other files by relative path, so it must be run from `sql/`. It loads, in this order: `reset.sql` (drops existing tables), `tables.sql`, `constraints.sql`, `seed.sql` (roles and cancellation reasons).

### 6. Load the sample data (optional)

`scripts/populate.py` loads mock data: users, buildings, rooms, time slots and reservations covering the demo scenarios. **It empties the tables (except `role` and `cancellation_reason`) before loading**, so it always restarts from the same state.

```bash
pip install -r requirements.txt
python scripts/populate.py     # reads DB_URL from .env
```

### Browsing the data

```bash
set -a; . ./.env; set +a
psql "$DB_URL"
```

Useful commands inside `psql`: `\dt` (list tables), `\d reservation` (describe a table), `SELECT * FROM room;`, `\q` (quit).

## Backend API

The backend is a simple REST API built with Python, Flask and PostgreSQL. Once the database is set up and populated (Setup, steps 1–6), start the server:

```bash
python run.py
```

It listens on `http://127.0.0.1:5000`. On macOS, port 5000 is often taken by AirPlay Receiver; pick another port with `PORT=5050 python run.py`.

## Web interface

The same server also serves the front end: open `http://127.0.0.1:5000/` (or the port you chose) in a browser and sign in with a demo account (password `demo1234`). Clicking a demo ID on the login page signs in directly.

It is plain HTML, CSS and JavaScript modules in `app/static/` (no build step, no npm). It only talks to the REST API below.

| Page | Who | What it does |
|---|---|---|
| Find a room | everyone | Availability grid (rooms × hourly slots) for a date, with building / type / capacity filters. Click a free hour to book, optionally inviting participants by user ID |
| My bookings | everyone | Upcoming, past and cancelled bookings; cancel, see and manage participants |
| Usage | admin | Bookings per room, per user (with role limits), busiest hours, cancellations by reason |
| Reservations | admin | Every reservation, searchable; cancel with a reason, or restore a cancelled one |
| Rooms | admin | Create and edit rooms, set their equipment, activate / deactivate, close a room for a day |
| Closures | admin | Planned closures; close a room or reopen it |
| Users | admin | Create and edit accounts, reset passwords, activate / deactivate |
| Reference data | admin | Buildings, room types, equipment, departments, time slots, role limits, cancellation reasons |

The top bar shows how many active bookings you have against your role's limit. Admin pages are grouped under **Administration**.

```
app/static/
├── index.html
├── css/style.css
└── js/
    ├── main.js            router, layout, login
    ├── api.js             fetch wrapper, token storage
    ├── store.js           cached reference data
    ├── ui.js              modals, toasts, date formatting
    └── views/             one file per page (+ actions.js: shared cancel / participants dialogs)
```

### Authentication

Log in to get a token, then send it as `Authorization: Bearer <token>` on every other route. Tokens expire after 8 hours. The demo password of every sample account is `demo1234`.

```http
POST /api/login
Content-Type: application/json

{"user_id":"student01","password":"demo1234"}
```

The response contains `token`, `user_id`, `full_name` and `role`. Routes marked **admin** require a token of an account with the `admin` role.

`JWT_SECRET` in `.env` signs the tokens: set it to a random value (command in `.env.example`) and never commit it.

### Trying the API

```bash
TOKEN=$(curl -s -X POST http://127.0.0.1:5000/api/login \
  -H "Content-Type: application/json" \
  -d '{"user_id":"student01","password":"demo1234"}' | python -c "import sys,json; print(json.load(sys.stdin)['token'])")

curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:5000/api/rooms
```

### Endpoints

All writes check the business rules inside a PostgreSQL transaction, and partial indexes also prevent double bookings.

**Reservations**

| Route | Notes |
|---|---|
| `GET /api/reservations?mine=true` | |
| `POST /api/reservations` | body: `{ "room_id": 1, "slot_id": 1, "reservation_date": "2026-11-19", "participants": [] }` |
| `POST /api/reservations/<id>/cancel` | |
| `POST /api/reservations/<id>/restore` | admin |
| `GET /api/reservations/<id>/participants` | owner, participant or admin |
| `POST /api/reservations/<id>/participants` | owner or admin, body: `{ "user_id": "student02" }` |
| `DELETE /api/reservations/<id>/participants/<user_id>` | owner or admin; a participant may remove themself |

**Availability**

| Route | Notes |
|---|---|
| `GET /api/slots` | |
| `GET /api/room/<room_id>/availability?date=2026-11-19` | |
| `GET /api/free-rooms?date=2026-11-19&slot_id=1` | |

**Rooms and closures**

| Route | Notes |
|---|---|
| `GET /api/rooms` | |
| `GET /api/rooms/<room_id>/facilities` | |
| `GET /api/closures` | |
| `POST /api/rooms`, `PUT /api/rooms/<room_id>` | admin, body: `building_id`, `room_type_id`, `name`, `capacity`, optional `floor` (`PUT` also accepts `is_active`) |
| `PUT /api/rooms/<room_id>/facilities` | admin, replaces the list, body: `{ "facilities": [{ "facility_id": 1, "quantity": 2 }] }` |
| `POST /api/rooms/<room_id>/closures` | admin, body: `{ "closure_date": "2026-11-19", "reason": "Maintenance" }` |
| `DELETE /api/closures/<closure_id>` | admin |
| `POST /api/slots`, `PUT /api/slots/<slot_id>` | admin, body: `{ "start_time": "08:00", "end_time": "09:30" }` |

**Reference data**

| Resource | Read | Create / update (admin) |
|---|---|---|
| Users | `GET /api/users/me`, `GET /api/users` (admin) | `POST /api/users`, `PUT /api/users/<user_id>` |
| Roles | `GET /api/roles` | `PUT /api/roles/<role_id>` |
| Departments | | `POST /api/departments`, `PUT /api/departments/<department_id>` |
| Buildings | `GET /api/buildings` | `POST /api/buildings`, `PUT /api/buildings/<building_id>` |
| Room types | `GET /api/room-types` | `POST /api/room-types`, `PUT /api/room-types/<room_type_id>` |
| Facilities | `GET /api/facilities` | `POST /api/facilities`, `PUT /api/facilities/<facility_id>` |
| Cancellation reasons | `GET /api/cancellation-reasons` | `POST /api/cancellation-reasons` |
