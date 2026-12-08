-- Recovery Ring shared case-state table.
-- The application connects with its server-side Supabase PostgreSQL credentials.
CREATE TABLE IF NOT EXISTS public.recovery_ring_state (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    state JSONB NOT NULL,
    revision BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.recovery_ring_state ENABLE ROW LEVEL SECURITY;
