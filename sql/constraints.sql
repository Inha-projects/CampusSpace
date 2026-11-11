-- one room, one active booking per date and slot
CREATE UNIQUE INDEX uq_room_slot
    ON reservation (room_id, reservation_date, slot_id)
    WHERE cancelled_at IS NULL;

-- one person, one active booking per date and slot
CREATE UNIQUE INDEX uq_user_slot
    ON reservation (user_id, reservation_date, slot_id)
    WHERE cancelled_at IS NULL;
