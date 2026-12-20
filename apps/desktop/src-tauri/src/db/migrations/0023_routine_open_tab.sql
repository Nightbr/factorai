-- Whether a routine's session opens in a tab when it fires (F22, ADR-0076).
--
-- NULL means "use the app-wide default" from `settings` (`routines.open_tab`),
-- the same inherit-by-absence `catchup_hours` uses; 0 and 1 are this routine's
-- own answer and beat the default in either direction. A plain `ADD COLUMN`, so
-- every existing routine inherits, and with the default off nothing changes.
ALTER TABLE routines ADD COLUMN open_tab INTEGER CHECK (open_tab IN (0, 1));
