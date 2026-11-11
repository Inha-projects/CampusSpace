CREATE TABLE department (
    department_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name          VARCHAR(100) NOT NULL UNIQUE
);

CREATE TABLE role (
    role_id                 INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    label                   VARCHAR(30) NOT NULL UNIQUE,
    max_active_reservations INT CHECK (max_active_reservations > 0)  -- NULL = unlimited
);

CREATE TABLE building (
    building_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name        VARCHAR(100) NOT NULL UNIQUE,
    address     VARCHAR(200)
);

CREATE TABLE room_type (
    room_type_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    label        VARCHAR(50) NOT NULL UNIQUE
);

CREATE TABLE facility (
    facility_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    label       VARCHAR(50) NOT NULL UNIQUE
);

CREATE TABLE time_slot (
    slot_id    INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    start_time TIME NOT NULL UNIQUE,
    end_time   TIME NOT NULL CHECK (end_time > start_time)
);

CREATE TABLE cancellation_reason (
    reason_id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    label     VARCHAR(100) NOT NULL UNIQUE
);

CREATE TABLE app_user (
    user_id       VARCHAR(20) PRIMARY KEY,
    full_name     VARCHAR(100) NOT NULL,
    email         VARCHAR(150) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role_id       INT NOT NULL REFERENCES role(role_id),
    department_id INT REFERENCES department(department_id),
    is_active     BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE room (
    room_id      INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    building_id  INT NOT NULL REFERENCES building(building_id),
    room_type_id INT NOT NULL REFERENCES room_type(room_type_id),
    name         VARCHAR(50) NOT NULL,
    floor        INT,
    capacity     INT NOT NULL CHECK (capacity > 0),
    is_active    BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE (building_id, name)
);

CREATE TABLE room_facility (
    room_id     INT REFERENCES room(room_id),
    facility_id INT REFERENCES facility(facility_id),
    quantity    INT NOT NULL DEFAULT 1 CHECK (quantity > 0),
    PRIMARY KEY (room_id, facility_id)
);

CREATE TABLE room_closure (
    closure_id   INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    room_id      INT NOT NULL REFERENCES room(room_id),
    closure_date DATE NOT NULL,
    reason       VARCHAR(200),
    UNIQUE (room_id, closure_date)
);

CREATE TABLE reservation (
    reservation_id   INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id          VARCHAR(20) NOT NULL REFERENCES app_user(user_id),
    room_id          INT NOT NULL REFERENCES room(room_id),
    slot_id          INT NOT NULL REFERENCES time_slot(slot_id),
    reservation_date DATE NOT NULL,
    created_at       TIMESTAMP NOT NULL DEFAULT now(),
    cancelled_at     TIMESTAMP,                                  -- NULL = active
    cancelled_by     VARCHAR(20) REFERENCES app_user(user_id),
    reason_id        INT REFERENCES cancellation_reason(reason_id),
    CHECK (cancelled_at IS NOT NULL OR (cancelled_by IS NULL AND reason_id IS NULL))
);

CREATE TABLE reservation_participant (
    reservation_id INT REFERENCES reservation(reservation_id),
    user_id        VARCHAR(20) REFERENCES app_user(user_id),
    PRIMARY KEY (reservation_id, user_id)
);
