-- A forge's labels, as a JSON array of their names (F34, ADR-0095). Linear's
-- issues have a priority instead, and an empty array.
ALTER TABLE issues ADD COLUMN labels TEXT NOT NULL DEFAULT '[]';
