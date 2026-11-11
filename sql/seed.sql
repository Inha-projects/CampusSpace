INSERT INTO role (label, max_active_reservations) VALUES
    ('student', 3),
    ('professor', 10),
    ('admin', NULL);

INSERT INTO cancellation_reason (label) VALUES
    ('cancelled by user'),
    ('room closed'),
    ('cancelled by admin');
