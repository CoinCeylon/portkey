-- Operators may open doors early for one confirmed event. The organizer's
-- signed schedule stays intact and admission can never extend past its end.
CREATE TABLE gate_openings (
  event_id TEXT PRIMARY KEY REFERENCES event_registration_jobs(event_id),
  opens_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', opens_at) IS opens_at)
) STRICT;

CREATE VIEW gate_windows AS
SELECT e.id, CASE WHEN j.phase = 'confirmed' AND g.opens_at < e.starts_at
                  THEN g.opens_at ELSE e.starts_at END AS starts_at, e.ends_at
FROM events e
LEFT JOIN gate_openings g ON g.event_id = e.id
LEFT JOIN event_registration_jobs j ON j.event_id = g.event_id;
