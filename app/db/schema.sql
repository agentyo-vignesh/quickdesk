-- QuickDesk schema. The API runs this on startup, so it is safe to run many times.
CREATE TABLE IF NOT EXISTS tickets (
    id           BIGSERIAL PRIMARY KEY,
    name         TEXT        NOT NULL,
    email        TEXT        NOT NULL,
    subject      TEXT        NOT NULL,
    description  TEXT        NOT NULL,
    category     TEXT        NOT NULL DEFAULT 'Other',      -- Billing | Technical | Account | Other
    priority     TEXT        NOT NULL DEFAULT 'Medium',     -- Low | Medium | High
    reply_draft  TEXT,                                      -- AI suggested reply for the agent
    ai_status    TEXT        NOT NULL DEFAULT 'pending',    -- ok | failed
    ai_model     TEXT,
    status       TEXT        NOT NULL DEFAULT 'Open'
                 CHECK (status IN ('Open', 'In progress', 'Resolved')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS tickets_created_at_idx ON tickets (created_at DESC);
