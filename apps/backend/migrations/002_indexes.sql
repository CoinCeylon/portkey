CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE INDEX otp_challenges_expiry ON otp_challenges(expires_at);
CREATE INDEX rate_limits_window ON rate_limits(window_start);
CREATE INDEX events_owner_start ON events(owner_id, starts_at, id);
CREATE INDEX events_catalog_start ON events(visibility, starts_at, id);
CREATE INDEX event_staff_user_role ON event_staff(user_id, role, event_id);
CREATE INDEX invitations_event_recipient ON invitations(event_id, recipient_email, role);
