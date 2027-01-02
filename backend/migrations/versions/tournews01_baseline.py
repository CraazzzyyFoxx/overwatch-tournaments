"""Baseline: the whole schema and its seed rows, in place of the 231 revisions up to v2.22.26.

It keeps the id of their head, so a database at that head has nothing to run. An older one fails with "Can't locate
revision": see ``migrations/README``.

Revision ID: tournews01
Revises:
Create Date: 2027-01-02

"""

from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "tournews01"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Plain SQL from pg_dump, and nothing imported from ``shared``: a later refactoring must not change what this creates.
# A table's indexes are in the order the old chain made them: a row that breaks two unique ones reports the first.
SCHEMA = r"""
CREATE SCHEMA achievements;
CREATE SCHEMA analytics;
CREATE SCHEMA auth;
CREATE SCHEMA balancer;
CREATE SCHEMA catalog;
CREATE SCHEMA draft;
CREATE SCHEMA encounter;
CREATE SCHEMA mix;
CREATE SCHEMA players;
CREATE SCHEMA quota;
CREATE SCHEMA rank;
CREATE SCHEMA realtime;
CREATE SCHEMA registration;
CREATE SCHEMA roster;
CREATE SCHEMA stats;
CREATE SCHEMA stream;
CREATE SCHEMA subscriptions;
CREATE SCHEMA tournament;

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;

CREATE TYPE encounter.encountergameresultsource AS ENUM ('captain_agreement', 'admin', 'admin_log', 'host');
CREATE TYPE encounter.encountergamestate AS ENUM ('planned', 'awaiting_result', 'disputed', 'confirmed', 'cancelled');
CREATE TYPE encounter.encounterresultauditaction AS ENUM (
    'confirm',
    'reopen',
    'auto_confirm',
    'auto_dispute',
    'import',
    'cascade_reset',
    'game_confirm',
    'game_correct',
    'game_cancel',
    'auto_pending'
);
CREATE TYPE encounter.encounterresultstatus AS ENUM ('none', 'pending_confirmation', 'confirmed', 'disputed');
CREATE TYPE encounter.encounterstatus AS ENUM ('COMPLETED', 'PENDING', 'OPEN');
CREATE TYPE encounter.pickbanactor AS ENUM ('team', 'decider', 'admin', 'system');
CREATE TYPE encounter.pickbanentrystatus AS ENUM ('available', 'picked', 'banned', 'played', 'protected');
CREATE TYPE encounter.pickbankind AS ENUM ('map', 'hero');
CREATE TYPE encounter.pickbanseedsource AS ENUM ('bracket_slot', 'standings', 'fallback_first_slot', 'admin');
CREATE TYPE encounter.pickbansessionstatus AS ENUM ('active', 'completed', 'cancelled');
CREATE TYPE tournament.pickbanfirstpickrule AS ENUM ('higher_seed');
CREATE TYPE tournament.pickbanmode AS ENUM ('pool', 'slots', 'progressive');
CREATE TYPE tournament.pickbanrotation AS ENUM (
    'fixed',
    'alternate',
    'result_winner_first',
    'result_loser_first',
    'result_loser_choice'
);
CREATE TYPE tournament.stageiteminputtype AS ENUM ('final', 'empty');
CREATE TYPE tournament.stageitemtype AS ENUM ('group', 'bracket_upper', 'bracket_lower', 'single_bracket');
CREATE TYPE tournament.stagetype AS ENUM (
    'round_robin',
    'single_elimination',
    'double_elimination',
    'swiss',
    'ffa_league',
    'individual_swiss'
);
CREATE TYPE tournament.tournamentstatus AS ENUM ('announcement', 'live', 'completed', 'archived');

CREATE FUNCTION stats.stat_def_slot() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
        BEGIN
          IF TG_OP = 'INSERT' THEN
            SELECT coalesce(max(d.slot), 0) + 1 INTO NEW.slot
            FROM stats.stat_def d WHERE d.discipline = NEW.discipline;
            RETURN NEW;
          ELSIF TG_OP = 'UPDATE' AND NEW.slot = OLD.slot AND NEW.discipline = OLD.discipline THEN
            RETURN NEW;
          ELSIF TG_OP = 'DELETE' THEN
            -- Waits for matches being written now: the first match of a game may already hold an array with this slot.
            LOCK TABLE stats.match IN SHARE MODE;
            IF NOT EXISTS (SELECT 1 FROM stats.match m WHERE m.discipline = OLD.discipline) THEN
              RETURN OLD;
            END IF;
          END IF;
          RAISE EXCEPTION 'stat % of % keeps its slot: stored values arrays refer to it', OLD.code, OLD.discipline
            USING HINT = 'Retire a stat with active = false.';
        END $$;

SET default_tablespace = '';

SET default_table_access_method = heap;

CREATE TABLE achievements.evaluation_result (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    achievement_rule_id bigint NOT NULL,
    workspace_member_id bigint NOT NULL,
    tournament_id bigint,
    match_id bigint,
    qualified_at timestamp with time zone DEFAULT now() NOT NULL,
    evidence_json json,
    rule_version integer NOT NULL,
    run_id uuid,
    encounter_id bigint,
    CONSTRAINT evaluation_result_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_achievements_evaluation_result_achievement_rule_id ON achievements.evaluation_result USING btree (achievement_rule_id);
CREATE INDEX ix_achievements_evaluation_result_match_id ON achievements.evaluation_result USING btree (match_id) WHERE (match_id IS NOT NULL);
CREATE INDEX ix_achievements_evaluation_result_run_id ON achievements.evaluation_result USING btree (run_id);
CREATE INDEX ix_achievements_evaluation_result_tournament_id ON achievements.evaluation_result USING btree (tournament_id);
CREATE INDEX ix_achievements_evaluation_result_workspace_member_id ON achievements.evaluation_result USING btree (workspace_member_id);
ALTER TABLE achievements.evaluation_result ADD CONSTRAINT uq_eval_result_rule_user_tournament_match UNIQUE (achievement_rule_id, workspace_member_id, tournament_id, encounter_id, match_id);
CREATE INDEX ix_achievements_evaluation_result_encounter_id ON achievements.evaluation_result USING btree (encounter_id) WHERE (encounter_id IS NOT NULL);
CREATE UNIQUE INDEX uq_eval_result_dedup_coalesced ON achievements.evaluation_result USING btree (achievement_rule_id, workspace_member_id, COALESCE(tournament_id, (0)::bigint), COALESCE(encounter_id, (0)::bigint), COALESCE(match_id, (0)::bigint));

CREATE TABLE achievements.evaluation_run (
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    trigger character varying NOT NULL,
    tournament_id bigint,
    rules_evaluated integer DEFAULT 0 NOT NULL,
    results_created integer DEFAULT 0 NOT NULL,
    results_removed integer DEFAULT 0 NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    status character varying DEFAULT 'running'::character varying NOT NULL,
    error_message character varying,
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    CONSTRAINT evaluation_run_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_achievements_evaluation_run_id ON achievements.evaluation_run USING btree (id);
CREATE INDEX ix_achievements_evaluation_run_workspace_id ON achievements.evaluation_run USING btree (workspace_id);
CREATE INDEX ix_achievements_evaluation_run_tournament_created ON achievements.evaluation_run USING btree (tournament_id, created_at DESC);

CREATE TABLE achievements.override (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    achievement_rule_id bigint NOT NULL,
    workspace_member_id bigint NOT NULL,
    tournament_id bigint,
    match_id bigint,
    action character varying NOT NULL,
    reason character varying NOT NULL,
    granted_by bigint NOT NULL,
    CONSTRAINT override_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_achievements_override_achievement_rule_id ON achievements.override USING btree (achievement_rule_id);
CREATE INDEX ix_achievements_override_match_id ON achievements.override USING btree (match_id);
CREATE INDEX ix_achievements_override_tournament_id ON achievements.override USING btree (tournament_id);
CREATE INDEX ix_achievements_override_workspace_member_id ON achievements.override USING btree (workspace_member_id);

CREATE TABLE achievements.rule (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    slug character varying NOT NULL,
    name character varying NOT NULL,
    description_ru character varying NOT NULL,
    description_en character varying NOT NULL,
    image_url character varying,
    entity_id bigint,
    category character varying NOT NULL,
    scope character varying NOT NULL,
    grain character varying NOT NULL,
    condition_tree json DEFAULT '{}'::json NOT NULL,
    depends_on json DEFAULT '[]'::json NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    rule_version integer DEFAULT 1 NOT NULL,
    min_tournament_id integer,
    discipline character varying(32) NOT NULL,
    entity_kind character varying(16) DEFAULT 'character'::character varying NOT NULL,
    CONSTRAINT ck_rule_entity_kind CHECK (((entity_kind)::text = 'character'::text)),
    CONSTRAINT rule_pkey PRIMARY KEY (id),
    CONSTRAINT uq_achievement_rule_workspace_slug UNIQUE (workspace_id, slug)
);
CREATE INDEX ix_achievements_rule_slug ON achievements.rule USING btree (slug);
CREATE INDEX ix_achievements_rule_workspace_id ON achievements.rule USING btree (workspace_id);

CREATE TABLE analytics.algorithms (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    name character varying NOT NULL,
    produces_shifts boolean DEFAULT true NOT NULL,
    CONSTRAINT algorithms_pkey PRIMARY KEY (id),
    CONSTRAINT algorithms_name_key UNIQUE (name)
);

CREATE TABLE analytics.anomaly_feedback (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    player_id bigint NOT NULL,
    kind character varying(32) NOT NULL,
    verdict character varying(16) NOT NULL,
    reviewer_user_id bigint,
    note text,
    CONSTRAINT anomaly_feedback_pkey PRIMARY KEY (id),
    CONSTRAINT uq_analytics_anomaly_feedback UNIQUE (tournament_id, player_id, kind)
);
CREATE INDEX ix_analytics_anomaly_feedback_kind ON analytics.anomaly_feedback USING btree (kind);
CREATE INDEX ix_analytics_anomaly_feedback_player_id ON analytics.anomaly_feedback USING btree (player_id);
CREATE INDEX ix_analytics_anomaly_feedback_reviewer_user_id ON analytics.anomaly_feedback USING btree (reviewer_user_id);
CREATE INDEX ix_analytics_anomaly_feedback_tournament_id ON analytics.anomaly_feedback USING btree (tournament_id);

CREATE TABLE analytics.job (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint,
    tournament_id bigint NOT NULL,
    requested_by_user_id bigint,
    kind character varying(16) NOT NULL,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    algorithms json,
    training_workspace_ids json,
    progress json DEFAULT '{}'::json NOT NULL,
    error text,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    CONSTRAINT job_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_analytics_job_requested_by_user_id ON analytics.job USING btree (requested_by_user_id);
CREATE INDEX ix_analytics_job_status ON analytics.job USING btree (status);
CREATE INDEX ix_analytics_job_tournament_id ON analytics.job USING btree (tournament_id);
CREATE INDEX ix_analytics_job_workspace_id ON analytics.job USING btree (workspace_id);
CREATE UNIQUE INDEX uq_analytics_job_one_running_per_workspace ON analytics.job USING btree (workspace_id) WHERE (status IN ('pending', 'running'));

CREATE TABLE analytics.match_quality (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    encounter_id bigint NOT NULL,
    algorithm_id bigint NOT NULL,
    competitiveness double precision NOT NULL,
    predictability double precision NOT NULL,
    skill_balance double precision NOT NULL,
    quality_score double precision NOT NULL,
    CONSTRAINT match_quality_pkey PRIMARY KEY (id),
    CONSTRAINT uq_analytics_match_quality UNIQUE (encounter_id, algorithm_id)
);
CREATE INDEX ix_analytics_match_quality_algorithm_id ON analytics.match_quality USING btree (algorithm_id);
CREATE INDEX ix_analytics_match_quality_encounter_id ON analytics.match_quality USING btree (encounter_id);

CREATE TABLE analytics.ml_model_artifact (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    algorithm_id bigint NOT NULL,
    model_kind character varying(32) NOT NULL,
    version character varying(32) NOT NULL,
    storage_uri text NOT NULL,
    feature_version character varying(32) NOT NULL,
    training_cutoff_tournament_id bigint,
    metrics json,
    feature_importance json,
    is_active boolean DEFAULT false NOT NULL,
    dimension_id bigint,
    role_id bigint,
    CONSTRAINT ml_model_artifact_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_analytics_ml_model_artifact_algorithm_id ON analytics.ml_model_artifact USING btree (algorithm_id);
CREATE INDEX ix_analytics_ml_model_artifact_is_active ON analytics.ml_model_artifact USING btree (is_active);
CREATE INDEX ix_analytics_ml_model_artifact_model_kind ON analytics.ml_model_artifact USING btree (model_kind);
CREATE INDEX ix_analytics_ml_model_artifact_training_cutoff_tournament_id ON analytics.ml_model_artifact USING btree (training_cutoff_tournament_id);
ALTER TABLE analytics.ml_model_artifact ADD CONSTRAINT uq_analytics_ml_model_artifact_role UNIQUE (algorithm_id, model_kind, role_id, version);

CREATE TABLE analytics.performance (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    player_id bigint NOT NULL,
    algorithm_id bigint NOT NULL,
    impact_score double precision NOT NULL,
    raw_value double precision NOT NULL,
    confidence double precision DEFAULT '0'::double precision NOT NULL,
    log_coverage double precision DEFAULT '0'::double precision NOT NULL,
    local_mean double precision DEFAULT '0'::double precision NOT NULL,
    local_std double precision DEFAULT '1'::double precision NOT NULL,
    local_residual double precision DEFAULT '0'::double precision NOT NULL,
    local_zscore double precision DEFAULT '0'::double precision NOT NULL,
    local_percentile double precision DEFAULT '50'::double precision NOT NULL,
    local_reference_n integer DEFAULT 0 NOT NULL,
    local_band_min_div integer,
    local_band_max_div integer,
    contributions json,
    base_value double precision,
    CONSTRAINT performance_pkey PRIMARY KEY (id),
    CONSTRAINT uq_analytics_performance UNIQUE (tournament_id, player_id, algorithm_id)
);
CREATE INDEX ix_analytics_performance_algorithm_id ON analytics.performance USING btree (algorithm_id);
CREATE INDEX ix_analytics_performance_player_id ON analytics.performance USING btree (player_id);
CREATE INDEX ix_analytics_performance_tournament_id ON analytics.performance USING btree (tournament_id);

CREATE TABLE analytics.player_anomaly (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    player_id bigint NOT NULL,
    kind character varying(32) NOT NULL,
    score double precision NOT NULL,
    confidence double precision DEFAULT '0'::double precision NOT NULL,
    reasons json NOT NULL,
    evidence json,
    source_encounter_id bigint,
    CONSTRAINT player_anomaly_pkey PRIMARY KEY (id),
    CONSTRAINT uq_analytics_player_anomaly UNIQUE (tournament_id, player_id, kind, source_encounter_id)
);
CREATE INDEX ix_analytics_player_anomaly_kind ON analytics.player_anomaly USING btree (kind);
CREATE INDEX ix_analytics_player_anomaly_player_id ON analytics.player_anomaly USING btree (player_id);
CREATE INDEX ix_analytics_player_anomaly_source_encounter_id ON analytics.player_anomaly USING btree (source_encounter_id);
CREATE INDEX ix_analytics_player_anomaly_tournament_id ON analytics.player_anomaly USING btree (tournament_id);

CREATE SEQUENCE analytics.tournament_id_seq;
CREATE TABLE analytics.player_shift (
    id bigint DEFAULT nextval('analytics.tournament_id_seq'::regclass) CONSTRAINT tournament_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT tournament_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint CONSTRAINT tournament_tournament_id_not_null NOT NULL,
    player_id bigint CONSTRAINT tournament_player_id_not_null NOT NULL,
    wins integer CONSTRAINT tournament_wins_not_null NOT NULL,
    losses integer CONSTRAINT tournament_losses_not_null NOT NULL,
    shift_one integer,
    shift_two integer,
    shift integer,
    CONSTRAINT tournament_pkey PRIMARY KEY (id)
);
ALTER SEQUENCE analytics.tournament_id_seq OWNED BY analytics.player_shift.id;
CREATE INDEX ix_analytics_player_shift_player_id ON analytics.player_shift USING btree (player_id);
CREATE INDEX ix_analytics_player_shift_tournament_id ON analytics.player_shift USING btree (tournament_id);
ALTER TABLE analytics.player_shift ADD CONSTRAINT uq_analytics_player_shift UNIQUE (tournament_id, player_id);

CREATE TABLE analytics.shifts (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    algorithm_id bigint NOT NULL,
    player_id bigint NOT NULL,
    shift double precision NOT NULL,
    effective_evidence double precision DEFAULT '0'::double precision NOT NULL,
    sample_tournaments integer DEFAULT 0 NOT NULL,
    sample_matches integer DEFAULT 0 NOT NULL,
    log_coverage double precision DEFAULT '0'::double precision NOT NULL,
    shift_sd double precision,
    CONSTRAINT shifts_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_analytics_shifts_algorithm_id ON analytics.shifts USING btree (algorithm_id);
CREATE INDEX ix_analytics_shifts_player_id ON analytics.shifts USING btree (player_id);
CREATE INDEX ix_analytics_shifts_tournament_id ON analytics.shifts USING btree (tournament_id);
ALTER TABLE analytics.shifts ADD CONSTRAINT uq_analytics_shifts UNIQUE (tournament_id, player_id, algorithm_id);

CREATE TABLE analytics.standings_distribution (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    team_id bigint NOT NULL,
    algorithm_id bigint NOT NULL,
    mean_position double precision NOT NULL,
    median_position double precision NOT NULL,
    p10_position double precision NOT NULL,
    p90_position double precision NOT NULL,
    prob_top1 double precision DEFAULT '0'::double precision NOT NULL,
    prob_top3 double precision DEFAULT '0'::double precision NOT NULL,
    prob_top8 double precision DEFAULT '0'::double precision NOT NULL,
    position_histogram json NOT NULL,
    strength double precision,
    strength_sd double precision,
    CONSTRAINT standings_distribution_pkey PRIMARY KEY (id),
    CONSTRAINT uq_analytics_standings_distribution UNIQUE (tournament_id, team_id, algorithm_id)
);
CREATE INDEX ix_analytics_standings_distribution_algorithm_id ON analytics.standings_distribution USING btree (algorithm_id);
CREATE INDEX ix_analytics_standings_distribution_team_id ON analytics.standings_distribution USING btree (team_id);
CREATE INDEX ix_analytics_standings_distribution_tournament_id ON analytics.standings_distribution USING btree (tournament_id);

CREATE TABLE analytics.tournament_odds (
    tournament_id bigint NOT NULL,
    generation bigint NOT NULL,
    status character varying(16) NOT NULL,
    teams jsonb DEFAULT '[]'::jsonb NOT NULL,
    start jsonb,
    computed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ck_tournament_odds_status CHECK ((status IN ('ready', 'waiting', 'unsupported', 'failed'))),
    CONSTRAINT tournament_odds_pkey PRIMARY KEY (tournament_id)
);

CREATE TABLE analytics.tournament_odds_step (
    tournament_id bigint NOT NULL,
    number integer NOT NULL,
    generation bigint NOT NULL,
    results jsonb NOT NULL,
    title jsonb NOT NULL,
    computed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tournament_odds_step_pkey PRIMARY KEY (tournament_id, number)
);

CREATE TABLE auth.api_key (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    auth_user_id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    public_id character varying(32) NOT NULL,
    secret_hash character varying(128) NOT NULL,
    name character varying(100) NOT NULL,
    expires_at timestamp with time zone,
    revoked_at timestamp with time zone,
    last_used_at timestamp with time zone,
    is_superuser boolean DEFAULT false NOT NULL,
    CONSTRAINT api_key_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_api_key_owner_workspace ON auth.api_key USING btree (auth_user_id, workspace_id);
CREATE INDEX ix_api_key_public_id_active ON auth.api_key USING btree (public_id, revoked_at);
CREATE INDEX ix_auth_api_key_auth_user_id ON auth.api_key USING btree (auth_user_id);
CREATE UNIQUE INDEX ix_auth_api_key_public_id ON auth.api_key USING btree (public_id);
CREATE INDEX ix_auth_api_key_workspace_id ON auth.api_key USING btree (workspace_id);

CREATE TABLE auth.api_key_scope (
    api_key_id bigint NOT NULL,
    scope character varying(64) NOT NULL,
    CONSTRAINT api_key_scope_pkey PRIMARY KEY (api_key_id, scope)
);

CREATE TABLE auth.oauth_connections (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    auth_user_id bigint NOT NULL,
    provider character varying(50) NOT NULL,
    provider_user_id character varying(255) NOT NULL,
    email character varying(255),
    username character varying(100) NOT NULL,
    display_name character varying(100),
    avatar_url character varying(500),
    access_token text,
    refresh_token text,
    token_expires_at timestamp with time zone,
    provider_data json,
    CONSTRAINT oauth_connections_pkey PRIMARY KEY (id),
    CONSTRAINT uq_provider_user UNIQUE (provider, provider_user_id)
);
CREATE INDEX ix_auth_oauth_connections_provider ON auth.oauth_connections USING btree (provider);
CREATE INDEX ix_auth_oauth_connections_provider_user_id ON auth.oauth_connections USING btree (provider_user_id);

CREATE TABLE auth.permissions (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    name character varying(100) NOT NULL,
    resource character varying(100) NOT NULL,
    action character varying(50) NOT NULL,
    description text,
    CONSTRAINT permissions_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_auth_permissions_action ON auth.permissions USING btree (action);
CREATE UNIQUE INDEX ix_auth_permissions_name ON auth.permissions USING btree (name);
CREATE INDEX ix_auth_permissions_resource ON auth.permissions USING btree (resource);

CREATE TABLE auth.refresh_token (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    token text NOT NULL,
    user_id bigint NOT NULL,
    session_id uuid NOT NULL,
    session_started_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    is_revoked boolean NOT NULL,
    revoked_at timestamp with time zone,
    user_agent character varying(500),
    ip_address character varying(45),
    CONSTRAINT refresh_token_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_auth_refresh_token_session_id ON auth.refresh_token USING btree (session_id);
CREATE UNIQUE INDEX ix_auth_refresh_token_token ON auth.refresh_token USING btree (token);
CREATE INDEX ix_auth_refresh_token_user_id ON auth.refresh_token USING btree (user_id);
CREATE INDEX ix_auth_refresh_token_expires_at ON auth.refresh_token USING btree (expires_at);

CREATE TABLE auth.role_permissions (
    id serial NOT NULL,
    role_id integer NOT NULL,
    permission_id integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT role_permissions_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_role_permissions_permission_id ON auth.role_permissions USING btree (permission_id);
CREATE INDEX ix_role_permissions_role_id ON auth.role_permissions USING btree (role_id);

CREATE TABLE auth.roles (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    name character varying(100) NOT NULL,
    description text,
    is_system boolean NOT NULL,
    workspace_id bigint,
    CONSTRAINT roles_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_auth_roles_name ON auth.roles USING btree (name);
CREATE INDEX ix_auth_roles_workspace_id ON auth.roles USING btree (workspace_id);
CREATE UNIQUE INDEX uq_roles_name_global ON auth.roles USING btree (name) WHERE (workspace_id IS NULL);
CREATE UNIQUE INDEX uq_roles_name_workspace ON auth.roles USING btree (name, workspace_id) WHERE (workspace_id IS NOT NULL);

CREATE TABLE auth."user" (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    email character varying(255) NOT NULL,
    username character varying(100) NOT NULL,
    hashed_password character varying(255),
    is_active boolean NOT NULL,
    is_superuser boolean NOT NULL,
    is_verified boolean NOT NULL,
    first_name character varying(100),
    last_name character varying(100),
    avatar_url character varying(500),
    CONSTRAINT user_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX ix_auth_user_email ON auth."user" USING btree (email);
CREATE UNIQUE INDEX ix_auth_user_username ON auth."user" USING btree (username);

CREATE TABLE auth.user_permission_deny (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    user_id bigint NOT NULL,
    permission_id bigint NOT NULL,
    workspace_id bigint,
    created_by bigint,
    reason text,
    CONSTRAINT user_permission_deny_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_auth_user_permission_deny_workspace_id ON auth.user_permission_deny USING btree (workspace_id);
CREATE INDEX ix_user_permission_deny_user_id ON auth.user_permission_deny USING btree (user_id);
CREATE UNIQUE INDEX uq_user_permission_deny_user_perm_workspace ON auth.user_permission_deny USING btree (user_id, permission_id, COALESCE(workspace_id, (0)::bigint));

CREATE TABLE auth.user_roles (
    id serial NOT NULL,
    user_id integer NOT NULL,
    role_id integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT user_roles_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_user_roles_role_id ON auth.user_roles USING btree (role_id);
CREATE INDEX ix_user_roles_user_id ON auth.user_roles USING btree (user_id);

CREATE TABLE balancer.balance (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    workspace_id bigint,
    algorithm character varying(32),
    division_grid_json json,
    division_scope character varying(32),
    config_json json,
    result_json json NOT NULL,
    saved_by bigint,
    saved_at timestamp with time zone DEFAULT now() NOT NULL,
    exported_at timestamp with time zone,
    export_status character varying(32),
    export_error text,
    formation_node_id bigint NOT NULL,
    CONSTRAINT balance_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_balancer_balance_tournament_id ON balancer.balance USING btree (tournament_id);
CREATE INDEX ix_balancer_balance_workspace_id ON balancer.balance USING btree (workspace_id);
ALTER TABLE balancer.balance ADD CONSTRAINT uq_balancer_balance_formation_node UNIQUE (formation_node_id);

CREATE TABLE balancer.balance_variant (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    balance_id bigint NOT NULL,
    variant_number integer NOT NULL,
    algorithm character varying(32) NOT NULL,
    objective_score double precision,
    statistics_json json,
    is_selected boolean DEFAULT false NOT NULL,
    CONSTRAINT balance_variant_pkey PRIMARY KEY (id),
    CONSTRAINT uq_balancer_balance_variant UNIQUE (balance_id, variant_number)
);
CREATE INDEX ix_balancer_balance_variant_balance_id ON balancer.balance_variant USING btree (balance_id);

CREATE TABLE balancer.member_hidden_rating (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    workspace_member_id bigint NOT NULL,
    mu double precision NOT NULL,
    sigma double precision NOT NULL,
    dimension_id bigint NOT NULL,
    role_id bigint NOT NULL,
    CONSTRAINT member_hidden_rating_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_balancer_member_hidden_rating_workspace_id ON balancer.member_hidden_rating USING btree (workspace_id);
ALTER TABLE balancer.member_hidden_rating ADD CONSTRAINT uq_member_hidden_rating_member_role_id UNIQUE (workspace_member_id, role_id);
CREATE INDEX ix_balancer_member_hidden_rating_role_id ON balancer.member_hidden_rating USING btree (role_id);

CREATE TABLE balancer.member_rank (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    workspace_member_id bigint NOT NULL,
    author_user_id bigint,
    rank_value integer NOT NULL,
    dimension_id bigint NOT NULL,
    role_id bigint NOT NULL,
    CONSTRAINT member_rank_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_balancer_member_rank_workspace_id ON balancer.member_rank USING btree (workspace_id);
CREATE INDEX ix_balancer_member_rank_workspace_member_id ON balancer.member_rank USING btree (workspace_member_id);
CREATE INDEX ix_balancer_member_rank_author_user_id ON balancer.member_rank USING btree (author_user_id);
CREATE UNIQUE INDEX uq_member_rank_canon_role ON balancer.member_rank USING btree (workspace_id, workspace_member_id, role_id) WHERE (author_user_id IS NULL);
CREATE UNIQUE INDEX uq_member_rank_author_role ON balancer.member_rank USING btree (workspace_id, author_user_id, workspace_member_id, role_id) WHERE (author_user_id IS NOT NULL);
CREATE INDEX ix_balancer_member_rank_role_id ON balancer.member_rank USING btree (role_id);

CREATE TABLE balancer.team (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    balance_id bigint NOT NULL,
    variant_id bigint,
    exported_team_id bigint,
    name character varying(255) NOT NULL,
    balancer_name character varying(255) NOT NULL,
    captain_battle_tag character varying(255),
    avg_sr double precision NOT NULL,
    total_sr integer NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    CONSTRAINT team_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_balancer_team_balance_id ON balancer.team USING btree (balance_id);
CREATE INDEX ix_balancer_team_exported_team_id ON balancer.team USING btree (exported_team_id);
CREATE INDEX ix_balancer_team_variant_id ON balancer.team USING btree (variant_id);

CREATE TABLE balancer.team_slot (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    team_id bigint NOT NULL,
    battle_tag_normalized character varying(255),
    assigned_rank integer NOT NULL,
    discomfort integer DEFAULT 0 NOT NULL,
    is_captain boolean DEFAULT false NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    dimension_id bigint,
    role_id bigint,
    CONSTRAINT team_slot_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_balancer_team_slot_battle_tag_normalized ON balancer.team_slot USING btree (battle_tag_normalized);
CREATE INDEX ix_balancer_team_slot_team_id ON balancer.team_slot USING btree (team_id);
CREATE INDEX ix_balancer_team_slot_role_id ON balancer.team_slot USING btree (role_id);

CREATE TABLE balancer.tournament_config (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    workspace_id bigint NOT NULL,
    config_json json DEFAULT '{}'::json NOT NULL,
    updated_by bigint,
    formation_node_id bigint NOT NULL,
    CONSTRAINT tournament_config_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_balancer_tournament_config_tournament_id ON balancer.tournament_config USING btree (tournament_id);
CREATE INDEX ix_balancer_tournament_config_workspace_id ON balancer.tournament_config USING btree (workspace_id);
ALTER TABLE balancer.tournament_config ADD CONSTRAINT uq_balancer_tournament_config_formation_node UNIQUE (formation_node_id);

CREATE TABLE balancer.user_config (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    user_id bigint NOT NULL,
    config_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    points_per_win integer,
    rating_mode character varying(16) DEFAULT 'points'::character varying NOT NULL,
    hero_ban_presets jsonb DEFAULT '{}'::jsonb NOT NULL,
    formation_defaults jsonb DEFAULT '{}'::jsonb NOT NULL,
    bot_lobby_regions jsonb DEFAULT '{}'::jsonb NOT NULL,
    points_by_discipline jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT ck_balancer_user_config_rating_mode CHECK ((rating_mode IN ('points', 'ranker'))),
    CONSTRAINT user_config_pkey PRIMARY KEY (id),
    CONSTRAINT uq_balancer_user_config_user UNIQUE (user_id)
);
CREATE INDEX ix_balancer_user_config_user_id ON balancer.user_config USING btree (user_id);

CREATE TABLE balancer.workspace_config (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    config_json json DEFAULT '{}'::json NOT NULL,
    updated_by bigint,
    ranker_json jsonb,
    CONSTRAINT workspace_config_pkey PRIMARY KEY (id),
    CONSTRAINT uq_balancer_workspace_config_workspace UNIQUE (workspace_id)
);
CREATE INDEX ix_balancer_workspace_config_workspace_id ON balancer.workspace_config USING btree (workspace_id);

CREATE TABLE catalog.alias_miss (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    discipline character varying(32) NOT NULL,
    kind character varying(16) NOT NULL,
    raw_name character varying(128) NOT NULL,
    occurrences integer DEFAULT 1 NOT NULL,
    first_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    last_ingest_job_id bigint,
    resolved_at timestamp with time zone,
    CONSTRAINT ck_alias_miss_kind CHECK ((kind IN ('character', 'map', 'mode', 'stat', 'event', 'role'))),
    CONSTRAINT alias_miss_pkey PRIMARY KEY (id),
    CONSTRAINT uq_alias_miss UNIQUE (discipline, kind, raw_name)
);
CREATE INDEX ix_alias_miss_ingest_job ON catalog.alias_miss USING btree (last_ingest_job_id);

CREATE TABLE catalog.discipline (
    code character varying(32) NOT NULL,
    name character varying(64) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT discipline_pkey PRIMARY KEY (code)
);

CREATE TABLE catalog.entity (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    discipline character varying(32) NOT NULL,
    kind character varying(16) NOT NULL,
    slug character varying(64) NOT NULL,
    name character varying(128) NOT NULL,
    image_path character varying,
    parent_id bigint,
    attrs jsonb DEFAULT '{}'::jsonb NOT NULL,
    aliases jsonb DEFAULT '[]'::jsonb NOT NULL,
    active boolean DEFAULT true NOT NULL,
    CONSTRAINT ck_entity_aliases CHECK ((jsonb_typeof(aliases) = 'array'::text)),
    CONSTRAINT ck_entity_attrs CHECK ((jsonb_typeof(attrs) = 'object'::text)),
    CONSTRAINT ck_entity_kind CHECK ((kind IN ('character', 'map', 'mode'))),
    CONSTRAINT entity_pkey PRIMARY KEY (id),
    CONSTRAINT uq_entity_slug UNIQUE (discipline, kind, slug),
    CONSTRAINT uq_entity_name UNIQUE (discipline, kind, name),
    CONSTRAINT uq_entity_id_kind UNIQUE (id, kind),
    CONSTRAINT uq_entity_id_discipline UNIQUE (id, discipline),
    CONSTRAINT uq_entity_key UNIQUE (id, discipline, kind)
);

CREATE TABLE catalog.role (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    dimension_id bigint CONSTRAINT role_dimension_id_not_null1 NOT NULL,
    workspace_id bigint,
    parent_role_id bigint,
    code character varying(64) NOT NULL,
    name character varying(128) NOT NULL,
    description text,
    selectable boolean DEFAULT true NOT NULL,
    active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    attrs jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT ck_role_attrs CHECK ((jsonb_typeof(attrs) = 'object'::text)),
    CONSTRAINT ck_role_workspace_is_child CHECK (((workspace_id IS NULL) OR (parent_role_id IS NOT NULL))),
    CONSTRAINT role_pkey PRIMARY KEY (id),
    CONSTRAINT uq_role_key UNIQUE (id, dimension_id)
);
CREATE UNIQUE INDEX uq_role_module_code ON catalog.role USING btree (dimension_id, code) WHERE (workspace_id IS NULL);
CREATE UNIQUE INDEX uq_role_workspace_code ON catalog.role USING btree (dimension_id, workspace_id, code) WHERE (workspace_id IS NOT NULL);

CREATE TABLE catalog.role_dimension (
    id bigserial NOT NULL,
    discipline character varying(32) NOT NULL,
    code character varying(32) NOT NULL,
    name character varying(64) NOT NULL,
    selection_mode character varying(8) NOT NULL,
    rated boolean DEFAULT false NOT NULL,
    active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    CONSTRAINT ck_role_dimension_selection_mode CHECK ((selection_mode IN ('single', 'multi'))),
    CONSTRAINT role_dimension_pkey PRIMARY KEY (id),
    CONSTRAINT uq_role_dimension_code UNIQUE (discipline, code),
    CONSTRAINT uq_role_dimension_key UNIQUE (id, discipline)
);
CREATE UNIQUE INDEX uq_role_dimension_rated ON catalog.role_dimension USING btree (discipline) WHERE rated;

CREATE TABLE draft.audit_event (
    id bigserial CONSTRAINT draft_audit_event_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT draft_audit_event_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    session_id bigint CONSTRAINT draft_audit_event_session_id_not_null NOT NULL,
    actor_auth_user_id bigint,
    action character varying(64) CONSTRAINT draft_audit_event_action_not_null NOT NULL,
    entity_type character varying(64) CONSTRAINT draft_audit_event_entity_type_not_null NOT NULL,
    entity_id bigint CONSTRAINT draft_audit_event_entity_id_not_null NOT NULL,
    reason text CONSTRAINT draft_audit_event_reason_not_null NOT NULL,
    before_json json CONSTRAINT draft_audit_event_before_json_not_null NOT NULL,
    after_json json CONSTRAINT draft_audit_event_after_json_not_null NOT NULL,
    CONSTRAINT draft_audit_event_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_draft_audit_event_actor_auth_user_id ON draft.audit_event USING btree (actor_auth_user_id);
CREATE INDEX ix_draft_audit_session_created ON draft.audit_event USING btree (session_id, created_at);

CREATE TABLE draft.pick (
    id bigserial CONSTRAINT draft_pick_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT draft_pick_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    session_id bigint CONSTRAINT draft_pick_session_id_not_null NOT NULL,
    overall_no integer CONSTRAINT draft_pick_overall_no_not_null NOT NULL,
    round_no integer CONSTRAINT draft_pick_round_no_not_null NOT NULL,
    pick_in_round integer CONSTRAINT draft_pick_pick_in_round_not_null NOT NULL,
    draft_team_id bigint CONSTRAINT draft_pick_draft_team_id_not_null NOT NULL,
    target_rank_value integer,
    status character varying(16) DEFAULT 'upcoming'::character varying CONSTRAINT draft_pick_status_not_null NOT NULL,
    picked_player_id bigint,
    picked_by_workspace_member_id bigint,
    is_autopick boolean DEFAULT false CONSTRAINT draft_pick_is_autopick_not_null NOT NULL,
    is_admin_override boolean DEFAULT false CONSTRAINT draft_pick_is_admin_override_not_null NOT NULL,
    clock_started_at timestamp with time zone,
    clock_expires_at timestamp with time zone,
    clock_remaining_ms integer,
    version integer DEFAULT 0 CONSTRAINT draft_pick_version_not_null NOT NULL,
    overtime_started_at timestamp with time zone,
    dimension_id bigint,
    target_role_id bigint,
    CONSTRAINT draft_pick_pkey PRIMARY KEY (id),
    CONSTRAINT uq_draft_pick_session_overall UNIQUE (session_id, overall_no)
);
CREATE INDEX ix_draft_pick_draft_team_id ON draft.pick USING btree (draft_team_id);
CREATE INDEX ix_draft_pick_picked_player_id ON draft.pick USING btree (picked_player_id);
CREATE INDEX ix_draft_pick_session_status ON draft.pick USING btree (session_id, status);
CREATE INDEX ix_draft_pick_target_role_id ON draft.pick USING btree (target_role_id);

CREATE TABLE draft.player (
    id bigserial CONSTRAINT draft_player_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT draft_player_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    session_id bigint CONSTRAINT draft_player_session_id_not_null NOT NULL,
    workspace_member_id bigint,
    status character varying(16) DEFAULT 'available'::character varying CONSTRAINT draft_player_status_not_null NOT NULL,
    is_captain boolean DEFAULT false CONSTRAINT draft_player_is_captain_not_null NOT NULL,
    drafted_by_team_id bigint,
    version integer DEFAULT 0 CONSTRAINT draft_player_version_not_null NOT NULL,
    registration_id bigint,
    dimension_id bigint,
    captain_role_id bigint,
    CONSTRAINT ck_draft_player_identity CHECK ((num_nonnulls(registration_id, workspace_member_id) >= 1)),
    CONSTRAINT draft_player_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_draft_player_drafted_by_team_id ON draft.player USING btree (drafted_by_team_id);
CREATE INDEX ix_draft_player_workspace_member_id ON draft.player USING btree (workspace_member_id);
CREATE INDEX ix_draft_player_session_status ON draft.player USING btree (session_id, status);
CREATE INDEX ix_draft_player_captain_role_id ON draft.player USING btree (captain_role_id);
ALTER TABLE draft.player ADD CONSTRAINT uq_draft_player_session_registration UNIQUE (session_id, registration_id);
CREATE INDEX ix_draft_player_registration_id ON draft.player USING btree (registration_id);

CREATE TABLE draft.session (
    id bigserial CONSTRAINT draft_session_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT draft_session_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint,
    workspace_id bigint CONSTRAINT draft_session_workspace_id_not_null NOT NULL,
    status character varying(16) DEFAULT 'setup'::character varying CONSTRAINT draft_session_status_not_null NOT NULL,
    blocked_reason character varying(64),
    format character varying(16) DEFAULT 'snake'::character varying CONSTRAINT draft_session_format_not_null NOT NULL,
    rounds integer DEFAULT 4 CONSTRAINT draft_session_rounds_not_null NOT NULL,
    pick_time_seconds integer DEFAULT 45 CONSTRAINT draft_session_pick_time_seconds_not_null NOT NULL,
    current_pick_id bigint,
    pool_source character varying(32) DEFAULT 'balancer_balance'::character varying CONSTRAINT draft_session_pool_source_not_null NOT NULL,
    source_balance_id bigint,
    autopick_strategy character varying(16) DEFAULT 'best_fit'::character varying CONSTRAINT draft_session_autopick_strategy_not_null NOT NULL,
    allow_admin_override boolean DEFAULT true CONSTRAINT draft_session_allow_admin_override_not_null NOT NULL,
    exported_at timestamp with time zone,
    export_status character varying(32),
    settings_json json DEFAULT '{}'::json CONSTRAINT draft_session_settings_json_not_null NOT NULL,
    version integer DEFAULT 0 CONSTRAINT draft_session_version_not_null NOT NULL,
    overtime_seconds integer DEFAULT 0 CONSTRAINT draft_session_overtime_seconds_not_null NOT NULL,
    discipline character varying(32) NOT NULL,
    custom_game_id bigint,
    lobby_index integer,
    formation_node_id bigint,
    CONSTRAINT ck_draft_session_formation_node CHECK (((tournament_id IS NULL) = (formation_node_id IS NULL))),
    CONSTRAINT ck_draft_session_lobby CHECK (((custom_game_id IS NULL) = (lobby_index IS NULL))),
    CONSTRAINT ck_draft_session_owner CHECK ((num_nonnulls(tournament_id, custom_game_id) = 1)),
    CONSTRAINT draft_session_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_draft_session_source_balance_id ON draft.session USING btree (source_balance_id);
CREATE INDEX ix_draft_session_workspace_id ON draft.session USING btree (workspace_id);
CREATE INDEX ix_draft_session_status_created ON draft.session USING btree (status, created_at);
CREATE INDEX ix_draft_session_tournament_status ON draft.session USING btree (tournament_id, status);
CREATE UNIQUE INDEX uq_draft_session_active_lobby ON draft.session USING btree (custom_game_id, lobby_index) WHERE (status IN ('setup', 'ready', 'live', 'paused'));
CREATE UNIQUE INDEX uq_draft_session_active_formation_node ON draft.session USING btree (formation_node_id) WHERE (status IN ('setup', 'ready', 'live', 'paused'));

CREATE TABLE draft.team (
    id bigserial CONSTRAINT draft_team_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT draft_team_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    session_id bigint CONSTRAINT draft_team_session_id_not_null NOT NULL,
    captain_workspace_member_id bigint,
    captain_auth_user_id bigint,
    name character varying(255) CONSTRAINT draft_team_name_not_null NOT NULL,
    draft_position integer CONSTRAINT draft_team_draft_position_not_null NOT NULL,
    exported_team_id bigint,
    pick_queue jsonb DEFAULT '[]'::jsonb CONSTRAINT draft_team_pick_queue_not_null NOT NULL,
    CONSTRAINT draft_team_pkey PRIMARY KEY (id),
    CONSTRAINT uq_draft_team_session_position UNIQUE (session_id, draft_position)
);
CREATE INDEX ix_draft_team_captain_auth_user_id ON draft.team USING btree (captain_auth_user_id);
CREATE INDEX ix_draft_team_captain_workspace_member_id ON draft.team USING btree (captain_workspace_member_id);
CREATE INDEX ix_draft_team_exported_team_id ON draft.team USING btree (exported_team_id);
CREATE INDEX ix_draft_team_session_id ON draft.team USING btree (session_id);

CREATE TABLE encounter.encounter (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    name character varying NOT NULL,
    closeness double precision,
    best_of integer DEFAULT 3 NOT NULL,
    scheduled_at timestamp with time zone,
    started_at timestamp with time zone,
    ended_at timestamp with time zone,
    current_game_position integer,
    tournament_id bigint,
    status encounter.encounterstatus NOT NULL,
    result_status encounter.encounterresultstatus DEFAULT 'none'::encounter.encounterresultstatus NOT NULL,
    confirmed_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    discipline character varying(32) NOT NULL,
    scoring_rule_id bigint NOT NULL,
    slot_count integer NOT NULL,
    result_source character varying(16),
    result_version bigint DEFAULT 0 NOT NULL,
    custom_game_id bigint,
    CONSTRAINT ck_encounter_best_of CHECK ((best_of >= 1)),
    CONSTRAINT ck_encounter_confirmed_completed CHECK (((result_status = 'confirmed'::encounter.encounterresultstatus) = (status = 'COMPLETED'::encounter.encounterstatus))),
    CONSTRAINT ck_encounter_confirmed_source CHECK (((result_status <> 'confirmed'::encounter.encounterresultstatus) OR (result_source IS NOT NULL))),
    CONSTRAINT ck_encounter_owner CHECK ((num_nonnulls(tournament_id, custom_game_id) = 1)),
    CONSTRAINT ck_encounter_result_source CHECK ((result_source IN ('games', 'series_claim', 'admin', 'import', 'host'))),
    CONSTRAINT ck_encounter_result_version CHECK ((result_version >= 0)),
    CONSTRAINT ck_encounter_slot_count CHECK ((slot_count >= 2)),
    CONSTRAINT encounter_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_encounter_status_live_upcoming ON encounter.encounter USING btree (tournament_id, status) WHERE (status = ANY (ARRAY['PENDING'::encounter.encounterstatus, 'OPEN'::encounter.encounterstatus]));
CREATE INDEX ix_encounter_tournament_status ON encounter.encounter USING btree (tournament_id, status);
CREATE INDEX ix_encounter_scheduled_at ON encounter.encounter USING btree (scheduled_at);
CREATE INDEX ix_encounter_started_at ON encounter.encounter USING btree (started_at);
CREATE INDEX ix_encounter_ended_at ON encounter.encounter USING btree (ended_at);
ALTER TABLE encounter.encounter ADD CONSTRAINT uq_encounter_id_tournament UNIQUE (id, tournament_id);
CREATE INDEX ix_encounter_workspace_id ON encounter.encounter USING btree (workspace_id);
CREATE INDEX ix_encounter_custom_game_id ON encounter.encounter USING btree (custom_game_id);

CREATE SEQUENCE encounter.encounter_game_id_seq;
CREATE TABLE encounter.game (
    id bigint DEFAULT nextval('encounter.encounter_game_id_seq'::regclass) CONSTRAINT encounter_game_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT encounter_game_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    encounter_id bigint CONSTRAINT encounter_game_encounter_id_not_null NOT NULL,
    "position" integer CONSTRAINT encounter_game_position_not_null NOT NULL,
    map_id bigint,
    state encounter.encountergamestate DEFAULT 'planned'::encounter.encountergamestate CONSTRAINT encounter_game_state_not_null NOT NULL,
    result_source encounter.encountergameresultsource,
    result_version integer DEFAULT 0 CONSTRAINT encounter_game_result_version_not_null NOT NULL,
    confirmed_at timestamp with time zone,
    map_kind character varying(16) DEFAULT 'map'::character varying NOT NULL,
    mode_id bigint,
    mode_kind character varying(16) DEFAULT 'mode'::character varying NOT NULL,
    CONSTRAINT ck_game_confirmed_shape CHECK (((state <> 'confirmed'::encounter.encountergamestate) OR ((result_source IS NOT NULL) AND (confirmed_at IS NOT NULL)))),
    CONSTRAINT ck_game_map_kind CHECK (((map_kind)::text = 'map'::text)),
    CONSTRAINT ck_game_mode_kind CHECK (((mode_kind)::text = 'mode'::text)),
    CONSTRAINT ck_game_position CHECK (("position" >= 1)),
    CONSTRAINT encounter_game_pkey PRIMARY KEY (id)
);
ALTER SEQUENCE encounter.encounter_game_id_seq OWNED BY encounter.game.id;
CREATE INDEX ix_game_encounter_id ON encounter.game USING btree (encounter_id);
CREATE INDEX ix_game_map_id ON encounter.game USING btree (map_id);
CREATE UNIQUE INDEX uq_game_encounter_position ON encounter.game USING btree (encounter_id, "position") WHERE (state <> 'cancelled'::encounter.encountergamestate);
ALTER TABLE encounter.game ADD CONSTRAINT uq_game_id_encounter UNIQUE (id, encounter_id);
CREATE INDEX ix_game_mode_id ON encounter.game USING btree (mode_id);

CREATE TABLE encounter.game_claim (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    encounter_id bigint NOT NULL,
    game_id bigint NOT NULL,
    claimant_team_id bigint NOT NULL,
    reporter_user_id bigint,
    basis_version integer NOT NULL,
    CONSTRAINT game_claim_pkey PRIMARY KEY (id),
    CONSTRAINT uq_game_claim_claimant UNIQUE (game_id, claimant_team_id),
    CONSTRAINT uq_game_claim_id_game UNIQUE (id, game_id)
);

CREATE TABLE encounter.game_claim_result (
    claim_id bigint NOT NULL,
    game_id bigint NOT NULL,
    encounter_team_id bigint NOT NULL,
    score integer,
    placement integer,
    column_values jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT ck_claim_result_placement CHECK (((placement IS NULL) OR (placement >= 1))),
    CONSTRAINT ck_claim_result_score CHECK (((score IS NULL) OR (score >= 0))),
    CONSTRAINT ck_claim_result_values CHECK ((jsonb_typeof(column_values) = 'object'::text)),
    CONSTRAINT game_claim_result_pkey PRIMARY KEY (claim_id, encounter_team_id)
);

CREATE TABLE encounter.game_team (
    game_id bigint NOT NULL,
    encounter_id bigint NOT NULL,
    encounter_team_id bigint NOT NULL,
    score integer,
    placement integer,
    column_values jsonb DEFAULT '{}'::jsonb NOT NULL,
    starting_side character varying(16),
    replay_code character varying(32),
    CONSTRAINT ck_game_team_placement CHECK (((placement IS NULL) OR (placement >= 1))),
    CONSTRAINT ck_game_team_score CHECK (((score IS NULL) OR (score >= 0))),
    CONSTRAINT ck_game_team_values CHECK ((jsonb_typeof(column_values) = 'object'::text)),
    CONSTRAINT game_team_pkey PRIMARY KEY (game_id, encounter_team_id)
);
CREATE UNIQUE INDEX uq_game_team_side ON encounter.game_team USING btree (game_id, starting_side) WHERE (starting_side IS NOT NULL);
CREATE INDEX ix_game_team_team ON encounter.game_team USING btree (encounter_team_id);

CREATE TABLE encounter.pick_ban_entry (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    session_id bigint NOT NULL,
    item_id integer NOT NULL,
    "order" integer NOT NULL,
    action_index integer,
    round integer,
    status encounter.pickbanentrystatus DEFAULT 'available'::encounter.pickbanentrystatus NOT NULL,
    carried_from_round integer,
    encounter_id bigint NOT NULL,
    picked_by_kind encounter.pickbanactor,
    picked_by_team_id bigint,
    protected_by_kind encounter.pickbanactor,
    protected_by_team_id bigint,
    picked_for_member_id bigint,
    CONSTRAINT ck_pick_ban_entry_picked_by CHECK (((picked_by_kind = 'team'::encounter.pickbanactor) = (picked_by_team_id IS NOT NULL))),
    CONSTRAINT ck_pick_ban_entry_protected_by CHECK (((protected_by_kind = 'team'::encounter.pickbanactor) = (protected_by_team_id IS NOT NULL))),
    CONSTRAINT pick_ban_entry_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_pick_ban_entry_item_id ON encounter.pick_ban_entry USING btree (item_id);
CREATE INDEX ix_pick_ban_entry_session_id ON encounter.pick_ban_entry USING btree (session_id);

CREATE TABLE encounter.pick_ban_session (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    encounter_id bigint NOT NULL,
    kind encounter.pickbankind NOT NULL,
    seed_source encounter.pickbanseedsource NOT NULL,
    resolved_sequence_json json NOT NULL,
    slot_reserves_json json,
    status encounter.pickbansessionstatus DEFAULT 'active'::encounter.pickbansessionstatus NOT NULL,
    awaiting_choice boolean DEFAULT false NOT NULL,
    undo_target_index integer,
    started_at timestamp with time zone,
    current_step_started_at timestamp with time zone,
    ruleset_json json NOT NULL,
    paused_at timestamp with time zone,
    pool_json json NOT NULL,
    first_team_id bigint,
    pending_chooser_team_id bigint,
    undo_requested_by_team_id bigint,
    CONSTRAINT pick_ban_session_pkey PRIMARY KEY (id),
    CONSTRAINT uq_pick_ban_session_encounter_kind UNIQUE (encounter_id, kind)
);
CREATE INDEX ix_pick_ban_session_encounter_id ON encounter.pick_ban_session USING btree (encounter_id);
ALTER TABLE encounter.pick_ban_session ADD CONSTRAINT uq_pick_ban_session_id_encounter UNIQUE (id, encounter_id);
CREATE INDEX ix_pick_ban_session_active_unpaused ON encounter.pick_ban_session USING btree (encounter_id) WHERE ((status = 'active'::encounter.pickbansessionstatus) AND (paused_at IS NULL));

CREATE TABLE encounter.pick_ban_submission (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    session_id bigint NOT NULL,
    step_index integer NOT NULL,
    attempt integer DEFAULT 1 NOT NULL,
    state character varying(16) NOT NULL,
    items_json json DEFAULT '[]'::json NOT NULL,
    locked_at timestamp with time zone,
    revealed_at timestamp with time zone,
    encounter_id bigint NOT NULL,
    encounter_team_id bigint,
    team_member_id bigint,
    CONSTRAINT ck_pick_ban_submission_state CHECK ((state IN ('draft', 'locked', 'revealed', 'voided'))),
    CONSTRAINT pick_ban_submission_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_pick_ban_submission_session_id ON encounter.pick_ban_submission USING btree (session_id);
CREATE UNIQUE INDEX uq_pick_ban_submission_step_team_attempt ON encounter.pick_ban_submission USING btree (session_id, step_index, encounter_team_id, team_member_id, attempt) NULLS NOT DISTINCT;

CREATE TABLE encounter.readiness (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    encounter_id bigint NOT NULL,
    encounter_team_id bigint NOT NULL,
    ready_user_id bigint,
    CONSTRAINT readiness_pkey PRIMARY KEY (id),
    CONSTRAINT uq_readiness_team UNIQUE (encounter_id, encounter_team_id)
);

CREATE SEQUENCE encounter.encounter_result_audit_id_seq;
CREATE TABLE encounter.result_audit (
    id bigint DEFAULT nextval('encounter.encounter_result_audit_id_seq'::regclass) CONSTRAINT encounter_result_audit_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT encounter_result_audit_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    encounter_id bigint CONSTRAINT encounter_result_audit_encounter_id_not_null NOT NULL,
    actor_user_id bigint,
    action encounter.encounterresultauditaction CONSTRAINT encounter_result_audit_action_not_null NOT NULL,
    from_result_status encounter.encounterresultstatus,
    to_result_status encounter.encounterresultstatus CONSTRAINT encounter_result_audit_to_result_status_not_null NOT NULL,
    adopted_team_id bigint,
    source character varying(32) CONSTRAINT encounter_result_audit_source_not_null NOT NULL,
    game_id bigint,
    game_result_version integer,
    reason text,
    result_version bigint NOT NULL,
    snapshot_scope character varying(16) NOT NULL,
    before jsonb,
    after jsonb NOT NULL,
    CONSTRAINT ck_result_audit_game_scope CHECK ((((snapshot_scope)::text = 'encounter'::text) OR (game_id IS NOT NULL))),
    CONSTRAINT ck_result_audit_scope CHECK ((snapshot_scope IN ('encounter', 'game'))),
    CONSTRAINT encounter_result_audit_pkey PRIMARY KEY (id)
);
ALTER SEQUENCE encounter.encounter_result_audit_id_seq OWNED BY encounter.result_audit.id;
CREATE INDEX ix_encounter_result_audit_encounter_created ON encounter.result_audit USING btree (encounter_id, created_at);
CREATE INDEX ix_result_audit_game_id ON encounter.result_audit USING btree (game_id);
ALTER TABLE encounter.result_audit ADD CONSTRAINT uq_result_audit_version UNIQUE (encounter_id, result_version);

CREATE SEQUENCE encounter.encounter_room_event_id_seq;
CREATE TABLE encounter.room_event (
    id bigint DEFAULT nextval('encounter.encounter_room_event_id_seq'::regclass) CONSTRAINT encounter_room_event_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT encounter_room_event_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    encounter_id bigint CONSTRAINT encounter_room_event_encounter_id_not_null NOT NULL,
    kind character varying(8),
    action character varying(64) CONSTRAINT encounter_room_event_action_not_null NOT NULL,
    source character varying(16) CONSTRAINT encounter_room_event_source_not_null NOT NULL,
    actor_auth_user_id bigint,
    reason text,
    data json DEFAULT '{}'::json CONSTRAINT encounter_room_event_data_not_null NOT NULL,
    encounter_team_id bigint,
    CONSTRAINT encounter_room_event_pkey PRIMARY KEY (id)
);
ALTER SEQUENCE encounter.encounter_room_event_id_seq OWNED BY encounter.room_event.id;
CREATE INDEX ix_encounter_room_event_encounter_created ON encounter.room_event USING btree (encounter_id, created_at);

CREATE TABLE encounter.scoring_rule (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    preset character varying(16) NOT NULL,
    columns jsonb DEFAULT '[]'::jsonb NOT NULL,
    placement_points double precision[] DEFAULT '{}'::double precision[] NOT NULL,
    game_formula character varying(500) NOT NULL,
    end_formula character varying(500) NOT NULL,
    CONSTRAINT ck_scoring_rule_columns CHECK ((jsonb_typeof(columns) = 'array'::text)),
    CONSTRAINT ck_scoring_rule_preset CHECK ((preset IN ('wins', 'points'))),
    CONSTRAINT scoring_rule_pkey PRIMARY KEY (id),
    CONSTRAINT uq_scoring_rule_id_workspace UNIQUE (id, workspace_id)
);

CREATE TABLE encounter.team (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    encounter_id bigint NOT NULL,
    tournament_id bigint,
    slot integer NOT NULL,
    team_id bigint,
    name character varying(255) NOT NULL,
    seed integer,
    active boolean DEFAULT true NOT NULL,
    score double precision DEFAULT 0 NOT NULL,
    placement integer,
    CONSTRAINT ck_team_placement CHECK (((placement IS NULL) OR (placement >= 1))),
    CONSTRAINT ck_team_score_finite CHECK ((score <> ALL (ARRAY['NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision]))),
    CONSTRAINT ck_team_slot CHECK ((slot >= 1)),
    CONSTRAINT team_pkey PRIMARY KEY (id),
    CONSTRAINT uq_team_id_encounter UNIQUE (id, encounter_id),
    CONSTRAINT uq_team_id_encounter_active UNIQUE (id, encounter_id, active)
);
CREATE UNIQUE INDEX uq_team_active_slot ON encounter.team USING btree (encounter_id, slot) WHERE active;
CREATE UNIQUE INDEX uq_team_active_source ON encounter.team USING btree (encounter_id, team_id) WHERE (active AND (team_id IS NOT NULL));
CREATE INDEX ix_team_team_id ON encounter.team USING btree (team_id);
CREATE INDEX ix_team_encounter_slot ON encounter.team USING btree (encounter_id, slot);

CREATE TABLE encounter.team_member (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    encounter_id bigint NOT NULL,
    encounter_team_id bigint NOT NULL,
    active boolean NOT NULL,
    workspace_member_id bigint NOT NULL,
    display_name_snapshot character varying(255) NOT NULL,
    rank integer,
    is_substitute boolean DEFAULT false NOT NULL,
    is_captain boolean DEFAULT false NOT NULL,
    CONSTRAINT team_member_pkey PRIMARY KEY (id),
    CONSTRAINT uq_team_member_member UNIQUE (encounter_team_id, workspace_member_id)
);
CREATE UNIQUE INDEX uq_team_member_active_member ON encounter.team_member USING btree (encounter_id, workspace_member_id) WHERE active;
CREATE INDEX ix_team_member_workspace_member_id ON encounter.team_member USING btree (workspace_member_id);

CREATE TABLE encounter.team_member_role (
    team_member_id bigint CONSTRAINT team_member_role_team_member_id_not_null1 NOT NULL,
    dimension_id bigint NOT NULL,
    role_id bigint NOT NULL,
    CONSTRAINT team_member_role_pkey PRIMARY KEY (team_member_id, role_id)
);
CREATE INDEX ix_encounter_team_member_role_role_id ON encounter.team_member_role USING btree (role_id);

CREATE TABLE encounter.team_report (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    encounter_id bigint NOT NULL,
    encounter_team_id bigint NOT NULL,
    reporter_user_id bigint,
    games_played integer,
    basis_version bigint NOT NULL,
    closeness integer,
    comment text,
    custom_fields_json json DEFAULT '{}'::json NOT NULL,
    CONSTRAINT ck_team_report_closeness CHECK (((closeness >= 1) AND (closeness <= 10))),
    CONSTRAINT ck_team_report_games CHECK (((games_played IS NULL) OR (games_played >= 1))),
    CONSTRAINT team_report_pkey PRIMARY KEY (id),
    CONSTRAINT uq_team_report_claimant UNIQUE (encounter_id, encounter_team_id),
    CONSTRAINT uq_team_report_id_encounter UNIQUE (id, encounter_id)
);

CREATE TABLE encounter.team_report_result (
    report_id bigint NOT NULL,
    encounter_id bigint NOT NULL,
    encounter_team_id bigint NOT NULL,
    score double precision NOT NULL,
    placement integer,
    wins integer,
    CONSTRAINT ck_report_result_placement CHECK (((placement IS NULL) OR (placement >= 1))),
    CONSTRAINT ck_report_result_score_finite CHECK ((score <> ALL (ARRAY['NaN'::double precision, 'Infinity'::double precision, '-Infinity'::double precision]))),
    CONSTRAINT ck_report_result_wins CHECK (((wins IS NULL) OR (wins >= 0))),
    CONSTRAINT team_report_result_pkey PRIMARY KEY (report_id, encounter_team_id)
);

CREATE TABLE mix.bot_lobby (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    custom_game_id bigint NOT NULL,
    lobby_index integer NOT NULL,
    encounter_id bigint NOT NULL,
    discipline character varying(32) NOT NULL,
    party_id character varying(128) NOT NULL,
    party_code character varying(64) NOT NULL,
    callback_token_sha256 character varying(64) NOT NULL,
    callback_secret character varying(256),
    match_id character varying(128),
    created_by_user_id bigint,
    CONSTRAINT ck_custom_game_bot_lobby_index CHECK (((lobby_index >= 0) AND (lobby_index <= 5))),
    CONSTRAINT bot_lobby_pkey PRIMARY KEY (id),
    CONSTRAINT uq_custom_game_bot_lobby_encounter UNIQUE (encounter_id),
    CONSTRAINT uq_custom_game_bot_lobby_token UNIQUE (callback_token_sha256)
);
CREATE INDEX ix_custom_game_bot_lobby_custom_game_id ON mix.bot_lobby USING btree (custom_game_id);

CREATE TABLE mix.co_host (
    custom_game_id bigint CONSTRAINT custom_game_co_host_custom_game_id_not_null NOT NULL,
    user_id bigint CONSTRAINT custom_game_co_host_user_id_not_null NOT NULL,
    CONSTRAINT custom_game_co_host_pkey PRIMARY KEY (custom_game_id, user_id)
);
CREATE INDEX ix_mix_co_host_user_id ON mix.co_host USING btree (user_id);

CREATE TABLE mix.custom_game (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    host_user_id bigint,
    name character varying(255) NOT NULL,
    status character varying(16) DEFAULT 'draft'::character varying NOT NULL,
    self_signup character varying(16) DEFAULT 'closed'::character varying NOT NULL,
    self_role_edit boolean DEFAULT false NOT NULL,
    lobby_count integer DEFAULT 1 NOT NULL,
    general_voice_channel_id bigint,
    discipline character varying(32) DEFAULT 'overwatch'::character varying NOT NULL,
    scoring_rule_id bigint NOT NULL,
    hero_ban_preset character varying(64),
    team_formation character varying(16) DEFAULT 'balance'::character varying NOT NULL,
    draft_pick_seconds integer DEFAULT 30 NOT NULL,
    hero_fearless boolean DEFAULT false NOT NULL,
    hero_ban_seconds integer,
    hero_pick_seconds integer,
    hero_free_order boolean DEFAULT false NOT NULL,
    hero_captains_only boolean DEFAULT false NOT NULL,
    starts_at timestamp with time zone,
    remind_at timestamp with time zone,
    CONSTRAINT ck_custom_game_draft_pick_seconds CHECK (((draft_pick_seconds >= 10) AND (draft_pick_seconds <= 600))),
    CONSTRAINT ck_custom_game_hero_ban_seconds CHECK (((hero_ban_seconds >= 10) AND (hero_ban_seconds <= 600))),
    CONSTRAINT ck_custom_game_hero_pick_seconds CHECK (((hero_pick_seconds >= 10) AND (hero_pick_seconds <= 600))),
    CONSTRAINT ck_custom_game_lobby_count CHECK (((lobby_count >= 1) AND (lobby_count <= 6))),
    CONSTRAINT ck_custom_game_self_signup CHECK ((self_signup IN ('closed', 'pool', 'benched'))),
    CONSTRAINT ck_custom_game_status CHECK ((status IN ('draft', 'balanced', 'completed', 'cancelled'))),
    CONSTRAINT ck_custom_game_team_formation CHECK ((team_formation IN ('balance', 'draft'))),
    CONSTRAINT custom_game_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_mix_custom_game_workspace_id ON mix.custom_game USING btree (workspace_id);
CREATE INDEX ix_mix_custom_game_host_user_id ON mix.custom_game USING btree (host_user_id);
ALTER TABLE mix.custom_game ADD CONSTRAINT uq_custom_game_owner_key UNIQUE (id, workspace_id, discipline);

CREATE TABLE mix.lobby (
    custom_game_id bigint CONSTRAINT custom_game_lobby_custom_game_id_not_null NOT NULL,
    lobby_index integer CONSTRAINT custom_game_lobby_lobby_index_not_null NOT NULL,
    selected_variant_index integer DEFAULT 0 CONSTRAINT custom_game_lobby_selected_variant_index_not_null NOT NULL,
    balance_result_json jsonb,
    balance_result_version integer DEFAULT 1 CONSTRAINT custom_game_lobby_balance_result_version_not_null NOT NULL,
    next_map_id bigint,
    balanced_at timestamp with time zone,
    team1_voice_channel_id bigint,
    team2_voice_channel_id bigint,
    next_map_kind character varying(16) DEFAULT 'map'::character varying CONSTRAINT custom_game_lobby_next_map_kind_not_null NOT NULL,
    live_encounter_id bigint,
    live_ban_preset character varying(64),
    lobby_code character varying(64),
    CONSTRAINT ck_custom_game_lobby_index CHECK (((lobby_index >= 0) AND (lobby_index <= 5))),
    CONSTRAINT ck_custom_game_lobby_next_map_kind CHECK (((next_map_kind)::text = 'map'::text)),
    CONSTRAINT custom_game_lobby_pkey PRIMARY KEY (custom_game_id, lobby_index),
    CONSTRAINT uq_custom_game_lobby_live_encounter UNIQUE (live_encounter_id)
);

CREATE TABLE mix.player (
    id bigserial CONSTRAINT custom_game_player_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT custom_game_player_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    custom_game_id bigint CONSTRAINT custom_game_player_custom_game_id_not_null NOT NULL,
    sort_order integer DEFAULT 0 CONSTRAINT custom_game_player_sort_order_not_null NOT NULL,
    workspace_member_id bigint CONSTRAINT custom_game_player_workspace_member_id_not_null NOT NULL,
    is_flex boolean DEFAULT false CONSTRAINT custom_game_player_is_flex_not_null NOT NULL,
    participation character varying(16) DEFAULT 'pool'::character varying CONSTRAINT custom_game_player_participation_not_null NOT NULL,
    role_selection_mode character varying(16) DEFAULT 'all_ranked'::character varying CONSTRAINT custom_game_player_role_selection_mode_not_null NOT NULL,
    lobby_pin integer,
    away boolean DEFAULT false NOT NULL,
    CONSTRAINT ck_custom_game_player_lobby_pin CHECK (((lobby_pin >= 0) AND (lobby_pin <= 5))),
    CONSTRAINT ck_custom_game_player_participation CHECK ((participation IN ('must_play', 'pool', 'benched'))),
    CONSTRAINT ck_custom_game_player_role_selection_mode CHECK ((role_selection_mode IN ('all_ranked', 'explicit'))),
    CONSTRAINT custom_game_player_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_mix_player_custom_game_id ON mix.player USING btree (custom_game_id);
CREATE INDEX ix_mix_player_workspace_member_id ON mix.player USING btree (workspace_member_id);
ALTER TABLE mix.player ADD CONSTRAINT uq_custom_game_player_member UNIQUE (custom_game_id, workspace_member_id);

CREATE TABLE mix.player_role (
    custom_game_player_id bigint CONSTRAINT custom_game_player_role_custom_game_player_id_not_null NOT NULL,
    priority integer CONSTRAINT custom_game_player_role_priority_not_null NOT NULL,
    dimension_id bigint CONSTRAINT custom_game_player_role_dimension_id_not_null NOT NULL,
    role_id bigint CONSTRAINT custom_game_player_role_role_id_not_null NOT NULL,
    CONSTRAINT ck_custom_game_player_role_priority CHECK ((priority > 0))
);
ALTER TABLE mix.player_role ADD CONSTRAINT uq_custom_game_player_role_priority UNIQUE (custom_game_player_id, priority);
ALTER TABLE mix.player_role ADD CONSTRAINT custom_game_player_role_pkey PRIMARY KEY (custom_game_player_id, role_id);
CREATE INDEX ix_mix_player_role_role_id ON mix.player_role USING btree (role_id);

CREATE TABLE mix.round (
    encounter_id bigint CONSTRAINT custom_game_round_encounter_id_not_null NOT NULL,
    lobby_index integer CONSTRAINT custom_game_round_lobby_index_not_null NOT NULL,
    points_per_win_applied integer,
    CONSTRAINT ck_custom_game_round_lobby_index CHECK (((lobby_index >= 0) AND (lobby_index <= 5))),
    CONSTRAINT custom_game_round_pkey PRIMARY KEY (encounter_id)
);

CREATE TABLE mix.round_member (
    encounter_id bigint CONSTRAINT custom_game_round_member_encounter_id_not_null NOT NULL,
    workspace_member_id bigint CONSTRAINT custom_game_round_member_workspace_member_id_not_null NOT NULL,
    busy boolean CONSTRAINT custom_game_round_member_busy_not_null NOT NULL,
    rank_delta_applied integer,
    rank_before integer,
    CONSTRAINT ck_custom_game_round_member_busy CHECK (((NOT busy) OR (rank_delta_applied IS NULL))),
    CONSTRAINT custom_game_round_member_pkey PRIMARY KEY (encounter_id, workspace_member_id)
);
CREATE INDEX ix_custom_game_round_member_workspace_member_id ON mix.round_member USING btree (workspace_member_id);

CREATE TABLE mix.team_name (
    custom_game_id bigint CONSTRAINT custom_game_team_name_custom_game_id_not_null NOT NULL,
    team_index integer CONSTRAINT custom_game_team_name_team_index_not_null NOT NULL,
    name character varying(60) CONSTRAINT custom_game_team_name_name_not_null NOT NULL,
    CONSTRAINT ck_custom_game_team_name_index CHECK (((team_index >= 0) AND (team_index <= 11))),
    CONSTRAINT custom_game_team_name_pkey PRIMARY KEY (custom_game_id, team_index)
);

CREATE TABLE players.favorite_event (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    kind character varying(64) NOT NULL,
    tournament_id bigint NOT NULL,
    player_id bigint NOT NULL,
    day date NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    announced_at timestamp with time zone,
    CONSTRAINT favorite_event_pkey PRIMARY KEY (id),
    CONSTRAINT uq_favorite_event UNIQUE (tournament_id, player_id, kind, day)
);
CREATE INDEX ix_favorite_event_pending ON players.favorite_event USING btree (kind, tournament_id) WHERE (announced_at IS NULL);
CREATE INDEX ix_players_favorite_event_player_id ON players.favorite_event USING btree (player_id);

CREATE TABLE players.favorite_player (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    auth_user_id bigint NOT NULL,
    player_id bigint NOT NULL,
    CONSTRAINT favorite_player_pkey PRIMARY KEY (id),
    CONSTRAINT uq_favorite_player_auth_user_player UNIQUE (auth_user_id, player_id)
);
CREATE INDEX ix_favorite_player_auth_user ON players.favorite_player USING btree (auth_user_id);
CREATE INDEX ix_players_favorite_player_auth_user_id ON players.favorite_player USING btree (auth_user_id);
CREATE INDEX ix_players_favorite_player_player_id ON players.favorite_player USING btree (player_id);

CREATE TABLE players.social_account (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    user_id bigint NOT NULL,
    provider character varying(64) NOT NULL,
    username character varying(255) NOT NULL,
    username_normalized character varying(255),
    url character varying(500),
    provider_user_id character varying(255),
    is_verified boolean DEFAULT false NOT NULL,
    is_primary boolean DEFAULT false NOT NULL,
    display_name character varying(255),
    CONSTRAINT social_account_pkey PRIMARY KEY (id),
    CONSTRAINT uq_social_account_user_provider_handle UNIQUE (user_id, provider, username_normalized)
);
CREATE INDEX ix_social_account_provider ON players.social_account USING btree (provider);
CREATE INDEX ix_social_account_provider_user_id ON players.social_account USING btree (provider_user_id);
CREATE INDEX ix_social_account_user_id ON players.social_account USING btree (user_id);
CREATE INDEX ix_social_account_username_normalized ON players.social_account USING btree (username_normalized);
CREATE UNIQUE INDEX uq_social_account_provider_subject ON players.social_account USING btree (provider, provider_user_id) WHERE (provider_user_id IS NOT NULL);
CREATE UNIQUE INDEX uq_social_account_user_provider_handle_nullnorm ON players.social_account USING btree (user_id, provider, lower(btrim((username)::text))) WHERE (username_normalized IS NULL);

CREATE TABLE players.social_account_visibility (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    account_id bigint NOT NULL,
    workspace_id bigint,
    CONSTRAINT social_account_visibility_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_social_account_visibility_account_id ON players.social_account_visibility USING btree (account_id);
CREATE INDEX ix_social_account_visibility_workspace_id ON players.social_account_visibility USING btree (workspace_id);
CREATE UNIQUE INDEX uq_social_visibility_global ON players.social_account_visibility USING btree (account_id) WHERE (workspace_id IS NULL);
CREATE UNIQUE INDEX uq_social_visibility_workspace ON players.social_account_visibility USING btree (account_id, workspace_id) WHERE (workspace_id IS NOT NULL);

CREATE TABLE players."user" (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    name character varying NOT NULL,
    avatar_url character varying(500),
    auth_user_id bigint,
    stream_visible boolean DEFAULT true NOT NULL,
    sessions_visible boolean DEFAULT true NOT NULL,
    CONSTRAINT user_pkey PRIMARY KEY (id),
    CONSTRAINT user_name_key UNIQUE (name)
);
CREATE UNIQUE INDEX ix_players_user_auth_user_id ON players."user" USING btree (auth_user_id);
CREATE INDEX ix_user_name_trgm ON players."user" USING gin (name public.gin_trgm_ops);
CREATE INDEX ix_user_name_initcap ON players."user" USING btree (initcap((name)::text));

CREATE TABLE players.user_merge_audit (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    source_user_id bigint,
    target_user_id bigint,
    operator_auth_user_id bigint,
    field_policy_json json NOT NULL,
    moved_identity_ids_json json NOT NULL,
    deduped_identity_ids_json json NOT NULL,
    affected_counts_json json NOT NULL,
    preview_snapshot_json json NOT NULL,
    CONSTRAINT user_merge_audit_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_players_user_merge_audit_operator_auth_user_id ON players.user_merge_audit USING btree (operator_auth_user_id);
CREATE INDEX ix_players_user_merge_audit_source_user_id ON players.user_merge_audit USING btree (source_user_id);
CREATE INDEX ix_players_user_merge_audit_target_user_id ON players.user_merge_audit USING btree (target_user_id);

CREATE TABLE public.audit_log (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    workspace_id bigint,
    actor_auth_user_id bigint,
    actor_label character varying(255),
    source character varying(16) NOT NULL,
    action character varying(64) NOT NULL,
    entity_type character varying(64),
    entity_id bigint,
    entity_label character varying(255),
    before_json jsonb,
    after_json jsonb,
    reason text,
    ip_address character varying(45),
    user_agent character varying(255),
    correlation_id character varying(64),
    CONSTRAINT audit_log_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_audit_log_actor_created ON public.audit_log USING btree (actor_auth_user_id, created_at);
CREATE INDEX ix_audit_log_entity_created ON public.audit_log USING btree (entity_type, entity_id, created_at);
CREATE INDEX ix_audit_log_workspace_created ON public.audit_log USING btree (workspace_id, created_at);

CREATE TABLE public.chat_message (
    id bigserial NOT NULL,
    room_kind character varying(16) NOT NULL,
    room_ref_id bigint NOT NULL,
    auth_user_id bigint NOT NULL,
    author_name text NOT NULL,
    author_role character varying(16) NOT NULL,
    body text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by_auth_user_id bigint,
    CONSTRAINT chat_message_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_chat_message_room ON public.chat_message USING btree (room_kind, room_ref_id, id);
CREATE INDEX ix_chat_message_author ON public.chat_message USING btree (room_kind, room_ref_id, auth_user_id, id);

CREATE TABLE public.chat_mute (
    room_kind character varying(16) NOT NULL,
    room_ref_id bigint NOT NULL,
    auth_user_id bigint NOT NULL,
    muted_until timestamp with time zone,
    reason text,
    created_by_auth_user_id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chat_mute_pkey PRIMARY KEY (room_kind, room_ref_id, auth_user_id)
);

CREATE TABLE public.chat_room_settings (
    room_kind character varying(16) NOT NULL,
    room_ref_id bigint NOT NULL,
    spectators_can_read boolean NOT NULL,
    updated_by_auth_user_id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT chat_room_settings_pkey PRIMARY KEY (room_kind, room_ref_id)
);

CREATE TABLE public.discord_message (
    id bigserial CONSTRAINT notification_delivery_id_not_null NOT NULL,
    channel character varying(32) CONSTRAINT notification_delivery_channel_not_null NOT NULL,
    target character varying(64) CONSTRAINT notification_delivery_target_not_null NOT NULL,
    dedupe_key character varying(128),
    notification_id bigint,
    workspace_id bigint,
    kind character varying(64) CONSTRAINT notification_delivery_kind_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT notification_delivery_created_at_not_null NOT NULL,
    subject character varying(160) NOT NULL,
    slot character varying(64) NOT NULL,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    discord_channel_id bigint,
    message_id bigint,
    error text,
    updated_at timestamp with time zone,
    card_json json,
    payload_json json,
    CONSTRAINT ck_discord_message_status CHECK ((status IN ('pending', 'posted', 'failed', 'deleting', 'deleted'))),
    CONSTRAINT discord_message_pkey PRIMARY KEY (id),
    CONSTRAINT uq_discord_message_target UNIQUE (channel, target, dedupe_key)
);
CREATE INDEX ix_discord_message_subject ON public.discord_message USING btree (subject);

CREATE TABLE public.division_grid (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint,
    slug character varying NOT NULL,
    name character varying NOT NULL,
    description character varying,
    source_workspace_id bigint,
    source_grid_id bigint,
    source_key character varying(255),
    source_fingerprint character varying(64),
    imported_at timestamp with time zone,
    archived_at timestamp with time zone,
    discipline character varying(32) DEFAULT 'overwatch'::character varying NOT NULL,
    CONSTRAINT division_grid_pkey PRIMARY KEY (id),
    CONSTRAINT division_grid_workspace_id_slug_key UNIQUE (workspace_id, slug)
);
CREATE INDEX ix_division_grid_source_fingerprint ON public.division_grid USING btree (source_fingerprint);
CREATE INDEX ix_division_grid_source_grid_id ON public.division_grid USING btree (source_grid_id);
CREATE INDEX ix_division_grid_source_key ON public.division_grid USING btree (source_key);
CREATE INDEX ix_division_grid_source_workspace_id ON public.division_grid USING btree (source_workspace_id);
CREATE INDEX ix_division_grid_workspace_id ON public.division_grid USING btree (workspace_id);
CREATE UNIQUE INDEX uq_division_grid_workspace_source_key_active ON public.division_grid USING btree (workspace_id, source_key) WHERE ((source_key IS NOT NULL) AND (archived_at IS NULL));

CREATE TABLE public.division_grid_import_job (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    source_workspace_id bigint,
    requested_by_user_id bigint,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    progress integer DEFAULT 0 NOT NULL,
    request_json json NOT NULL,
    result_json json,
    error text,
    idempotency_key character varying(255) NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    CONSTRAINT division_grid_import_job_pkey PRIMARY KEY (id),
    CONSTRAINT division_grid_import_job_workspace_id_idempotency_key_key UNIQUE (workspace_id, idempotency_key)
);
CREATE INDEX ix_division_grid_import_job_requested_by_user_id ON public.division_grid_import_job USING btree (requested_by_user_id);
CREATE INDEX ix_division_grid_import_job_source_workspace_id ON public.division_grid_import_job USING btree (source_workspace_id);
CREATE INDEX ix_division_grid_import_job_workspace_id ON public.division_grid_import_job USING btree (workspace_id);
CREATE INDEX ix_division_grid_import_job_status ON public.division_grid_import_job USING btree (status);

CREATE TABLE public.division_grid_mapping (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    source_version_id bigint NOT NULL,
    target_version_id bigint NOT NULL,
    name character varying NOT NULL,
    is_complete boolean DEFAULT false NOT NULL,
    CONSTRAINT division_grid_mapping_pkey PRIMARY KEY (id),
    CONSTRAINT division_grid_mapping_source_version_id_target_version_id_key UNIQUE (source_version_id, target_version_id)
);
CREATE INDEX ix_division_grid_mapping_source_version_id ON public.division_grid_mapping USING btree (source_version_id);
CREATE INDEX ix_division_grid_mapping_target_version_id ON public.division_grid_mapping USING btree (target_version_id);

CREATE TABLE public.division_grid_mapping_rule (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    mapping_id bigint NOT NULL,
    source_tier_id bigint NOT NULL,
    target_tier_id bigint NOT NULL,
    weight double precision DEFAULT '1'::double precision NOT NULL,
    is_primary boolean DEFAULT false NOT NULL,
    CONSTRAINT division_grid_mapping_rule_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_division_grid_mapping_rule_mapping_id ON public.division_grid_mapping_rule USING btree (mapping_id);
CREATE INDEX ix_division_grid_mapping_rule_source_tier_id ON public.division_grid_mapping_rule USING btree (source_tier_id);
CREATE INDEX ix_division_grid_mapping_rule_target_tier_id ON public.division_grid_mapping_rule USING btree (target_tier_id);

CREATE TABLE public.division_grid_tier (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    version_id bigint NOT NULL,
    slug character varying NOT NULL,
    number bigint NOT NULL,
    name character varying NOT NULL,
    sort_order bigint NOT NULL,
    rank_min bigint NOT NULL,
    rank_max bigint,
    icon_url character varying NOT NULL,
    native_rank_min bigint,
    native_rank_max bigint,
    canonical_number bigint,
    CONSTRAINT division_grid_tier_pkey PRIMARY KEY (id),
    CONSTRAINT division_grid_tier_version_id_slug_key UNIQUE (version_id, slug),
    CONSTRAINT division_grid_tier_version_id_sort_order_key UNIQUE (version_id, sort_order)
);
CREATE INDEX ix_division_grid_tier_version_id ON public.division_grid_tier USING btree (version_id);

CREATE TABLE public.division_grid_version (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    grid_id bigint NOT NULL,
    version bigint NOT NULL,
    label character varying NOT NULL,
    status character varying DEFAULT 'draft'::character varying NOT NULL,
    created_from_version_id bigint,
    published_at timestamp with time zone,
    CONSTRAINT division_grid_version_pkey PRIMARY KEY (id),
    CONSTRAINT division_grid_version_grid_id_version_key UNIQUE (grid_id, version)
);
CREATE INDEX ix_division_grid_version_created_from_version_id ON public.division_grid_version USING btree (created_from_version_id);
CREATE INDEX ix_division_grid_version_grid_id ON public.division_grid_version USING btree (grid_id);

CREATE TABLE public.event_outbox (
    id bigserial NOT NULL,
    event_id character varying(64) NOT NULL,
    event_type character varying(128) NOT NULL,
    exchange character varying(255),
    routing_key character varying(255) NOT NULL,
    payload_json json NOT NULL,
    status character varying(16) NOT NULL,
    attempts integer NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    published_at timestamp with time zone,
    last_error text,
    CONSTRAINT event_outbox_pkey PRIMARY KEY (id),
    CONSTRAINT event_outbox_event_id_key UNIQUE (event_id)
);
CREATE INDEX ix_event_outbox_pending_created ON public.event_outbox USING btree (created_at, id) WHERE (status IN ('pending', 'failed'));

CREATE TABLE public.notification (
    id bigserial NOT NULL,
    audience character varying(16) NOT NULL,
    recipient_auth_user_id bigint,
    workspace_id bigint,
    kind character varying(64) NOT NULL,
    payload_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    actor_auth_user_id bigint,
    published_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    source_workspace_id bigint,
    dedupe_key character varying(128),
    CONSTRAINT ck_notification_non_user_has_no_recipient CHECK ((((audience)::text = 'user'::text) OR (recipient_auth_user_id IS NULL))),
    CONSTRAINT ck_notification_non_workspace_has_no_workspace CHECK ((((audience)::text = 'workspace'::text) OR (workspace_id IS NULL))),
    CONSTRAINT ck_notification_user_has_recipient CHECK ((((audience)::text <> 'user'::text) OR (recipient_auth_user_id IS NOT NULL))),
    CONSTRAINT ck_notification_workspace_has_workspace CHECK ((((audience)::text <> 'workspace'::text) OR (workspace_id IS NOT NULL))),
    CONSTRAINT notification_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_notification_recipient_published ON public.notification USING btree (recipient_auth_user_id, published_at DESC);
CREATE INDEX ix_notification_audience_published ON public.notification USING btree (audience, published_at DESC) WHERE ((audience)::text <> 'user'::text);
CREATE INDEX ix_notification_source_workspace_published ON public.notification USING btree (source_workspace_id, published_at DESC) WHERE (source_workspace_id IS NOT NULL);
CREATE UNIQUE INDEX uq_notification_dedupe ON public.notification USING btree (kind, dedupe_key, recipient_auth_user_id, workspace_id) NULLS NOT DISTINCT WHERE (dedupe_key IS NOT NULL);

CREATE TABLE public.notification_preference (
    auth_user_id bigint NOT NULL,
    discord_dm jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tournament_news boolean DEFAULT false NOT NULL,
    CONSTRAINT notification_preference_pkey PRIMARY KEY (auth_user_id)
);

CREATE TABLE public.notification_read (
    auth_user_id bigint NOT NULL,
    notification_id bigint NOT NULL,
    read_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT notification_read_pkey PRIMARY KEY (auth_user_id, notification_id)
);

CREATE TABLE public.notification_workspace_config (
    workspace_id bigint NOT NULL,
    discord_channel_id bigint,
    locale character varying(2) DEFAULT 'ru'::character varying NOT NULL,
    broadcast_kinds jsonb DEFAULT '["registration.opened", "check_in.opened", "predictions.opened", "tournament.finished"]'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    discord_channels jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT notification_workspace_config_pkey PRIMARY KEY (workspace_id)
);

CREATE TABLE public.settings (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    key character varying NOT NULL,
    value json DEFAULT '{}'::json NOT NULL,
    description character varying,
    updated_by bigint,
    CONSTRAINT settings_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX ix_settings_key ON public.settings USING btree (key);

CREATE TABLE public.workspace (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    slug character varying NOT NULL,
    name character varying NOT NULL,
    description character varying,
    icon_url character varying,
    is_active boolean DEFAULT true NOT NULL,
    timezone character varying(64) DEFAULT 'Europe/Moscow'::character varying NOT NULL,
    branding_enabled boolean DEFAULT false NOT NULL,
    brand_primary character varying,
    brand_secondary character varying,
    brand_background character varying,
    brand_surface character varying,
    brand_accent character varying,
    brand_foreground character varying,
    brand_muted character varying,
    brand_border character varying,
    brand_ring character varying,
    brand_destructive character varying,
    subdomain character varying(63),
    seo_title character varying,
    seo_description character varying,
    custom_domain character varying(255),
    custom_domain_verified_at timestamp with time zone,
    custom_domain_verification_token character varying(64),
    discord_guild_id character varying(32),
    newcomer_scope character varying(16) DEFAULT 'global'::character varying NOT NULL,
    is_hidden boolean DEFAULT false NOT NULL,
    discord_guild_verified_at timestamp with time zone,
    discord_guild_verified_by_auth_user_id bigint,
    owner_id bigint,
    verification_status character varying(16) DEFAULT 'unverified'::character varying NOT NULL,
    quota_plan_id bigint,
    tagline character varying(120),
    about text,
    discord_url character varying(512),
    twitch_url character varying(512),
    boosty_url character varying(512),
    disciplines_enabled character varying(32)[] DEFAULT '{overwatch}'::character varying[] NOT NULL,
    achievement_eval_mode character varying(16) DEFAULT 'live'::character varying NOT NULL,
    CONSTRAINT workspace_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX ix_workspace_custom_domain ON public.workspace USING btree (custom_domain);
CREATE UNIQUE INDEX ix_workspace_slug ON public.workspace USING btree (slug);
CREATE UNIQUE INDEX ix_workspace_subdomain ON public.workspace USING btree (subdomain);
ALTER TABLE public.workspace ADD CONSTRAINT uq_workspace_discord_guild_id UNIQUE (discord_guild_id);
CREATE INDEX ix_workspace_owner_id ON public.workspace USING btree (owner_id);
CREATE INDEX ix_workspace_quota_plan_id ON public.workspace USING btree (quota_plan_id);

CREATE TABLE public.workspace_division_grid_default (
    workspace_id bigint NOT NULL,
    discipline character varying(32) NOT NULL,
    version_id bigint NOT NULL,
    CONSTRAINT workspace_division_grid_default_pkey PRIMARY KEY (workspace_id, discipline)
);
CREATE INDEX ix_workspace_division_grid_default_version_id ON public.workspace_division_grid_default USING btree (version_id);

CREATE TABLE public.workspace_member (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    player_id bigint NOT NULL,
    display_name character varying(255),
    removed_at timestamp with time zone,
    observed_only boolean DEFAULT false NOT NULL,
    CONSTRAINT workspace_member_pkey PRIMARY KEY (id),
    CONSTRAINT uq_workspace_member_id_workspace UNIQUE (id, workspace_id),
    CONSTRAINT uq_workspace_member_workspace_player UNIQUE (workspace_id, player_id)
);
CREATE INDEX ix_workspace_member_player_id ON public.workspace_member USING btree (player_id);
CREATE INDEX ix_workspace_member_workspace_id ON public.workspace_member USING btree (workspace_id);

CREATE TABLE quota.api_key_limit (
    api_key_id bigint NOT NULL,
    requests_per_minute integer,
    heavy_per_day integer,
    concurrent_heavy integer,
    max_upload_bytes bigint,
    max_items_per_request integer,
    updated_by bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT api_key_limit_pkey PRIMARY KEY (api_key_id)
);

CREATE TABLE quota.operation (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    slug character varying(64) NOT NULL,
    cost integer DEFAULT 1 NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    description text,
    CONSTRAINT ck_quota_operation_cost CHECK ((cost >= 0)),
    CONSTRAINT operation_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX ix_quota_operation_slug ON quota.operation USING btree (slug);

CREATE TABLE quota.plan (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    slug character varying(32) NOT NULL,
    title character varying(64) NOT NULL,
    description text,
    CONSTRAINT plan_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX ix_quota_plan_slug ON quota.plan USING btree (slug);

CREATE TABLE quota.plan_limit (
    plan_id bigint NOT NULL,
    scope character varying(16) NOT NULL,
    requests_per_minute integer,
    heavy_per_day integer,
    concurrent_heavy integer,
    max_upload_bytes bigint,
    max_items_per_request integer,
    CONSTRAINT ck_quota_plan_limit_nonneg CHECK (((COALESCE(requests_per_minute, 0) >= 0) AND (COALESCE(heavy_per_day, 0) >= 0) AND (COALESCE(concurrent_heavy, 0) >= 0) AND (COALESCE(max_upload_bytes, (0)::bigint) >= 0) AND (COALESCE(max_items_per_request, 0) >= 0))),
    CONSTRAINT plan_limit_pkey PRIMARY KEY (plan_id, scope)
);

CREATE TABLE quota.workspace_limit (
    workspace_id bigint NOT NULL,
    scope character varying(16) NOT NULL,
    requests_per_minute integer,
    heavy_per_day integer,
    concurrent_heavy integer,
    max_upload_bytes bigint,
    max_items_per_request integer,
    updated_by bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT workspace_limit_pkey PRIMARY KEY (workspace_id, scope)
);

CREATE TABLE rank.account_profile (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    discipline character varying(32) NOT NULL,
    social_account_id bigint NOT NULL,
    display_name character varying(255),
    avatar_url text,
    attrs jsonb DEFAULT '{}'::jsonb NOT NULL,
    canonical_id character varying(255),
    canonical_checked_at timestamp with time zone,
    upstream_updated_at timestamp with time zone,
    fetched_at timestamp with time zone NOT NULL,
    is_public boolean DEFAULT false NOT NULL,
    career_read_at timestamp with time zone,
    CONSTRAINT account_profile_pkey PRIMARY KEY (id),
    CONSTRAINT account_profile_social_account_id_key UNIQUE (social_account_id)
);

CREATE SEQUENCE rank.battle_tag_state_id_seq;
CREATE TABLE rank.account_state (
    id bigint DEFAULT nextval('rank.battle_tag_state_id_seq'::regclass) CONSTRAINT battle_tag_state_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT battle_tag_state_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    social_account_id bigint CONSTRAINT battle_tag_state_social_account_id_not_null NOT NULL,
    handle character varying(255) CONSTRAINT battle_tag_state_battle_tag_not_null NOT NULL,
    external_id character varying(255),
    last_checked_at timestamp with time zone,
    last_success_at timestamp with time zone,
    status character varying(32) DEFAULT 'pending'::character varying CONSTRAINT battle_tag_state_status_not_null NOT NULL,
    consecutive_failures integer DEFAULT 0 CONSTRAINT battle_tag_state_consecutive_failures_not_null NOT NULL,
    next_eligible_at timestamp with time zone,
    last_error text,
    priority_tier smallint DEFAULT '0'::smallint CONSTRAINT battle_tag_state_priority_tier_not_null NOT NULL,
    discipline character varying(32) NOT NULL,
    region character varying(16),
    CONSTRAINT battle_tag_state_pkey PRIMARY KEY (id),
    CONSTRAINT battle_tag_state_social_account_id_key UNIQUE (social_account_id)
);
ALTER SEQUENCE rank.battle_tag_state_id_seq OWNED BY rank.account_state.id;

CREATE TABLE rank.career_snapshot (
    id bigserial NOT NULL,
    discipline character varying(32) NOT NULL,
    social_account_id bigint NOT NULL,
    platform character varying(16),
    queue character varying(16),
    season integer,
    "character" character varying(64) NOT NULL,
    stats jsonb NOT NULL,
    digest character varying(32) NOT NULL,
    captured_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT career_snapshot_pkey PRIMARY KEY (id),
    CONSTRAINT uq_career_snapshot_series UNIQUE NULLS NOT DISTINCT (social_account_id, platform, queue, "character", season)
);

CREATE TABLE rank.character_rate (
    id bigserial NOT NULL,
    discipline character varying(32) NOT NULL,
    captured_on date NOT NULL,
    platform character varying(16),
    queue character varying(16),
    region character varying(16),
    division character varying(32),
    map character varying(64),
    "character" character varying(64) NOT NULL,
    pickrate double precision,
    winrate double precision,
    banrate double precision,
    CONSTRAINT character_rate_pkey PRIMARY KEY (id),
    CONSTRAINT uq_character_rate_slice UNIQUE NULLS NOT DISTINCT (discipline, captured_on, platform, queue, region, division, map, "character")
);

CREATE TABLE rank.fetch_log (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    social_account_id bigint,
    handle character varying(255) CONSTRAINT fetch_log_battle_tag_not_null NOT NULL,
    status character varying(32) NOT NULL,
    source character varying(32) NOT NULL,
    error text,
    snapshots_written integer DEFAULT 0 NOT NULL,
    discipline character varying(32) NOT NULL,
    CONSTRAINT fetch_log_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_fetch_log_created_at ON rank.fetch_log USING btree (created_at);
CREATE INDEX ix_fetch_log_status_created ON rank.fetch_log USING btree (status, created_at);

CREATE TABLE rank.play_session (
    id bigserial NOT NULL,
    discipline character varying(32) NOT NULL,
    social_account_id bigint NOT NULL,
    platform character varying(16),
    queue character varying(16),
    season integer,
    previous_at timestamp with time zone,
    ended_at timestamp with time zone NOT NULL,
    captured_at timestamp with time zone NOT NULL,
    games integer NOT NULL,
    won integer NOT NULL,
    lost integer NOT NULL,
    seconds integer NOT NULL,
    characters jsonb NOT NULL,
    records jsonb NOT NULL,
    CONSTRAINT play_session_pkey PRIMARY KEY (id),
    CONSTRAINT uq_play_session UNIQUE NULLS NOT DISTINCT (social_account_id, ended_at, platform, queue, season)
);

CREATE TABLE rank.rank_snapshot (
    id bigserial NOT NULL,
    user_id bigint NOT NULL,
    social_account_id bigint NOT NULL,
    handle character varying(255) CONSTRAINT rank_snapshot_battle_tag_not_null NOT NULL,
    platform character varying(16),
    role character varying(16),
    division character varying(32),
    tier smallint,
    season integer,
    rank_value integer,
    mapping_version character varying(64),
    is_ranked boolean DEFAULT true NOT NULL,
    captured_at timestamp with time zone DEFAULT now() NOT NULL,
    source character varying(32) DEFAULT 'scheduled'::character varying NOT NULL,
    discipline character varying(32) NOT NULL,
    queue character varying(16),
    lp integer,
    wins integer,
    losses integer,
    CONSTRAINT rank_snapshot_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_rank_rank_snapshot_captured_at ON rank.rank_snapshot USING btree (captured_at);
CREATE INDEX ix_rank_snapshot_user_captured ON rank.rank_snapshot USING btree (user_id, captured_at);
CREATE INDEX ix_rank_snapshot_series_captured ON rank.rank_snapshot USING btree (social_account_id, role, platform, queue, captured_at);
CREATE INDEX ix_rank_snapshot_latest_ranked ON rank.rank_snapshot USING btree (social_account_id, role, queue, captured_at DESC) WHERE ((rank_value IS NOT NULL) AND (is_ranked IS TRUE));

CREATE TABLE realtime.workspace_event (
    id bigserial NOT NULL,
    topic text NOT NULL,
    event_type character varying(128) NOT NULL,
    workspace_id bigint,
    tournament_id bigint,
    actor_user_id bigint,
    schema_version smallint DEFAULT '1'::smallint NOT NULL,
    payload jsonb NOT NULL,
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT workspace_event_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_realtime_workspace_event_actor_user_id ON realtime.workspace_event USING btree (actor_user_id);
CREATE INDEX ix_realtime_workspace_event_occurred_at ON realtime.workspace_event USING btree (occurred_at);
CREATE INDEX ix_realtime_workspace_event_topic_id ON realtime.workspace_event USING btree (topic, id);
CREATE INDEX ix_realtime_workspace_event_tournament_id ON realtime.workspace_event USING btree (tournament_id);
CREATE INDEX ix_realtime_workspace_event_workspace_id ON realtime.workspace_event USING btree (workspace_id);

CREATE TABLE registration.form (
    id bigserial CONSTRAINT registration_form_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT registration_form_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint CONSTRAINT registration_form_tournament_id_not_null NOT NULL,
    workspace_id bigint CONSTRAINT registration_form_workspace_id_not_null NOT NULL,
    require_open_profile boolean DEFAULT false CONSTRAINT registration_form_require_open_profile_not_null NOT NULL,
    open_profile_scope character varying(8) DEFAULT 'main'::character varying CONSTRAINT registration_form_open_profile_scope_not_null NOT NULL,
    show_ranks boolean DEFAULT false CONSTRAINT registration_form_show_ranks_not_null NOT NULL,
    hide_registrations boolean DEFAULT false CONSTRAINT registration_form_hide_registrations_not_null NOT NULL,
    current_version_id bigint,
    CONSTRAINT registration_form_pkey PRIMARY KEY (id),
    CONSTRAINT uq_registration_form_tournament UNIQUE (tournament_id)
);
CREATE INDEX ix_registration_form_tournament_id ON registration.form USING btree (tournament_id);
CREATE INDEX ix_registration_form_workspace_id ON registration.form USING btree (workspace_id);

CREATE TABLE registration.form_template (
    id bigserial CONSTRAINT registration_form_template_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT registration_form_template_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint CONSTRAINT registration_form_template_workspace_id_not_null NOT NULL,
    name character varying(64) CONSTRAINT registration_form_template_name_not_null NOT NULL,
    schema_json json CONSTRAINT registration_form_template_schema_json_not_null NOT NULL,
    created_by bigint,
    discipline character varying(32) CONSTRAINT registration_form_template_discipline_not_null NOT NULL,
    CONSTRAINT registration_form_template_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_registration_form_template_workspace_id ON registration.form_template USING btree (workspace_id);
CREATE UNIQUE INDEX uq_registration_form_template_name ON registration.form_template USING btree (workspace_id, lower((name)::text));

CREATE TABLE registration.form_version (
    id bigserial CONSTRAINT registration_form_version_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT registration_form_version_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    form_id bigint CONSTRAINT registration_form_version_form_id_not_null NOT NULL,
    number integer CONSTRAINT registration_form_version_number_not_null NOT NULL,
    schema_json json CONSTRAINT registration_form_version_schema_json_not_null NOT NULL,
    created_by bigint,
    CONSTRAINT registration_form_version_pkey PRIMARY KEY (id),
    CONSTRAINT uq_registration_form_version_number UNIQUE (form_id, number)
);
CREATE INDEX ix_registration_form_version_form_id ON registration.form_version USING btree (form_id);

CREATE TABLE registration.google_sheet_binding (
    id bigserial CONSTRAINT registration_google_sheet_binding_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT registration_google_sheet_binding_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    feed_id bigint CONSTRAINT registration_google_sheet_binding_feed_id_not_null NOT NULL,
    registration_id bigint CONSTRAINT registration_google_sheet_binding_registration_id_not_null NOT NULL,
    source_record_key character varying(255) CONSTRAINT registration_google_sheet_binding_source_record_key_not_null NOT NULL,
    raw_row_json json,
    parsed_fields_json json,
    row_hash character varying(128),
    last_seen_at timestamp with time zone,
    CONSTRAINT registration_google_sheet_binding_pkey PRIMARY KEY (id),
    CONSTRAINT uq_registration_google_sheet_binding_key UNIQUE (feed_id, source_record_key),
    CONSTRAINT uq_registration_google_sheet_binding_registration UNIQUE (registration_id)
);
CREATE INDEX ix_registration_google_sheet_binding_feed_id ON registration.google_sheet_binding USING btree (feed_id);
CREATE INDEX ix_registration_google_sheet_binding_registration_id ON registration.google_sheet_binding USING btree (registration_id);

CREATE TABLE registration.google_sheet_feed (
    id bigserial CONSTRAINT registration_google_sheet_feed_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT registration_google_sheet_feed_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint CONSTRAINT registration_google_sheet_feed_tournament_id_not_null NOT NULL,
    source_url text CONSTRAINT registration_google_sheet_feed_source_url_not_null NOT NULL,
    sheet_id character varying(255) CONSTRAINT registration_google_sheet_feed_sheet_id_not_null NOT NULL,
    gid character varying(64),
    title character varying(255),
    auto_sync_enabled boolean DEFAULT false CONSTRAINT registration_google_sheet_feed_auto_sync_enabled_not_null NOT NULL,
    auto_sync_interval_seconds integer DEFAULT 300 CONSTRAINT registration_google_sheet_f_auto_sync_interval_seconds_not_null NOT NULL,
    header_row_json json,
    mapping_config_json json,
    value_mapping_json json,
    last_synced_at timestamp with time zone,
    last_sync_status character varying(32),
    last_error text,
    registration_node_id bigint NOT NULL,
    CONSTRAINT registration_google_sheet_feed_pkey PRIMARY KEY (id),
    CONSTRAINT uq_registration_google_sheet_feed_tournament UNIQUE (tournament_id)
);
CREATE INDEX ix_registration_google_sheet_feed_tournament_id ON registration.google_sheet_feed USING btree (tournament_id);
CREATE INDEX ix_google_sheet_feed_registration_node_id ON registration.google_sheet_feed USING btree (registration_node_id);

CREATE TABLE registration.identity (
    id bigserial CONSTRAINT registration_identity_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT registration_identity_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    registration_id bigint CONSTRAINT registration_identity_registration_id_not_null NOT NULL,
    provider character varying(32) CONSTRAINT registration_identity_provider_not_null NOT NULL,
    handle character varying(255) CONSTRAINT registration_identity_handle_not_null NOT NULL,
    handle_normalized character varying(255) CONSTRAINT registration_identity_handle_normalized_not_null NOT NULL,
    "position" integer DEFAULT 0 CONSTRAINT registration_identity_position_not_null NOT NULL,
    CONSTRAINT registration_identity_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_registration_identity_registration_id ON registration.identity USING btree (registration_id);
CREATE INDEX ix_registration_identity_handle ON registration.identity USING btree (provider, handle_normalized);
ALTER TABLE registration.identity ADD CONSTRAINT uq_registration_identity_position UNIQUE (registration_id, provider, "position") DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE registration.identity ADD CONSTRAINT uq_registration_identity_handle UNIQUE (registration_id, provider, handle_normalized) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE registration.note (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    registration_id bigint,
    registration_team_id bigint,
    author_id bigint,
    body text NOT NULL,
    edited_at timestamp with time zone,
    CONSTRAINT ck_registration_note_one_target CHECK (((registration_id IS NULL) <> (registration_team_id IS NULL))),
    CONSTRAINT note_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_registration_note_tournament_id ON registration.note USING btree (tournament_id);
CREATE INDEX ix_registration_note_registration_id ON registration.note USING btree (registration_id);
CREATE INDEX ix_registration_note_registration_team_id ON registration.note USING btree (registration_team_id);

CREATE TABLE registration.note_attachment (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    note_id bigint NOT NULL,
    s3_key character varying(512) NOT NULL,
    filename character varying(255) NOT NULL,
    content_type character varying(127) NOT NULL,
    size_bytes integer NOT NULL,
    uploaded_by bigint,
    CONSTRAINT note_attachment_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_registration_note_attachment_note_id ON registration.note_attachment USING btree (note_id);

CREATE TABLE registration.registration (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    workspace_member_id bigint,
    display_name character varying(255),
    stream_pov boolean DEFAULT false NOT NULL,
    public_notes text,
    admin_notes text,
    custom_fields_json json,
    submitted_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by bigint,
    balancer_profile_overridden_at timestamp with time zone,
    registration_team_id bigint,
    team_slot_code character varying(16),
    is_team_manager boolean DEFAULT false NOT NULL,
    form_version_id bigint,
    organizer_notes text,
    CONSTRAINT registration_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_registration_registration_tournament_id ON registration.registration USING btree (tournament_id);
CREATE INDEX ix_registration_registration_workspace_member_id ON registration.registration USING btree (workspace_member_id);
CREATE UNIQUE INDEX uq_registration_user ON registration.registration USING btree (tournament_id, workspace_member_id) WHERE (deleted_at IS NULL);
CREATE INDEX ix_registration_registration_registration_team_id ON registration.registration USING btree (registration_team_id);
CREATE INDEX ix_registration_registration_form_version_id ON registration.registration USING btree (form_version_id);

CREATE TABLE registration.registration_entry (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    registration_node_id bigint NOT NULL,
    registration_id bigint NOT NULL,
    status character varying(32) DEFAULT 'pending'::character varying NOT NULL,
    checked_in boolean DEFAULT false NOT NULL,
    checked_in_at timestamp with time zone,
    checked_in_by bigint,
    balancer_status character varying(32) DEFAULT 'not_in_balancer'::character varying NOT NULL,
    exclude_reason character varying(64),
    is_reserve boolean DEFAULT false NOT NULL,
    is_substitute boolean DEFAULT false NOT NULL,
    reviewed_at timestamp with time zone,
    reviewed_by bigint,
    deleted_at timestamp with time zone,
    deleted_by bigint,
    status_reason text,
    CONSTRAINT registration_entry_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_registration_entry_registration_node_id ON registration.registration_entry USING btree (registration_node_id);
CREATE INDEX ix_registration_entry_registration_id ON registration.registration_entry USING btree (registration_id);
CREATE UNIQUE INDEX uq_registration_entry_node_registration ON registration.registration_entry USING btree (registration_node_id, registration_id) WHERE (deleted_at IS NULL);
CREATE INDEX ix_registration_entry_node_balancer_status ON registration.registration_entry USING btree (registration_node_id, status, balancer_status) WHERE (deleted_at IS NULL);

CREATE TABLE registration.role (
    id bigserial CONSTRAINT registration_role_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT registration_role_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    registration_id bigint CONSTRAINT registration_role_registration_id_not_null NOT NULL,
    is_primary boolean DEFAULT false CONSTRAINT registration_role_is_primary_not_null NOT NULL,
    priority integer DEFAULT 0 CONSTRAINT registration_role_priority_not_null NOT NULL,
    rank_value integer,
    is_active boolean DEFAULT true CONSTRAINT registration_role_is_active_not_null NOT NULL,
    dimension_id bigint CONSTRAINT registration_role_dimension_id_not_null NOT NULL,
    role_id bigint CONSTRAINT registration_role_role_id_not_null NOT NULL,
    CONSTRAINT registration_role_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_registration_role_registration_id ON registration.role USING btree (registration_id);
ALTER TABLE registration.role ADD CONSTRAINT uq_registration_role_role UNIQUE (registration_id, role_id);
CREATE INDEX ix_registration_role_role_id ON registration.role USING btree (role_id);

CREATE TABLE registration.role_entity (
    id bigserial CONSTRAINT registration_role_hero_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT registration_role_hero_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    role_id bigint CONSTRAINT registration_role_hero_role_id_not_null NOT NULL,
    entity_id bigint CONSTRAINT registration_role_hero_hero_id_not_null NOT NULL,
    priority integer CONSTRAINT registration_role_hero_priority_not_null NOT NULL,
    entity_kind character varying(16) DEFAULT 'character'::character varying CONSTRAINT registration_role_entity_entity_kind_not_null NOT NULL,
    CONSTRAINT ck_registration_role_entity_kind CHECK (((entity_kind)::text = 'character'::text)),
    CONSTRAINT registration_role_entity_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_registration_role_entity_role_id ON registration.role_entity USING btree (role_id);
ALTER TABLE registration.role_entity ADD CONSTRAINT uq_reg_role_entity_role_entity UNIQUE (role_id, entity_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE registration.role_entity ADD CONSTRAINT uq_reg_role_entity_role_priority UNIQUE (role_id, priority) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE registration.status (
    id bigserial CONSTRAINT registration_status_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT registration_status_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint,
    scope character varying(32) CONSTRAINT registration_status_scope_not_null NOT NULL,
    slug character varying(32) CONSTRAINT registration_status_slug_not_null NOT NULL,
    kind character varying(16) DEFAULT 'custom'::character varying CONSTRAINT registration_status_kind_not_null NOT NULL,
    icon_slug character varying(128),
    icon_color character varying(32),
    name character varying(64) CONSTRAINT registration_status_name_not_null NOT NULL,
    description text,
    excludes_from_balancer boolean DEFAULT false CONSTRAINT registration_status_excludes_from_balancer_not_null NOT NULL,
    excludes_from_ready boolean DEFAULT false CONSTRAINT registration_status_excludes_from_ready_not_null NOT NULL,
    CONSTRAINT registration_status_pkey PRIMARY KEY (id),
    CONSTRAINT uq_registration_status_workspace_scope_slug UNIQUE (workspace_id, scope, slug, kind)
);
CREATE INDEX ix_registration_status_workspace_id ON registration.status USING btree (workspace_id);
CREATE INDEX ix_registration_status_workspace_scope ON registration.status USING btree (workspace_id, scope);

CREATE TABLE registration.team (
    id bigserial CONSTRAINT registration_team_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT registration_team_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint CONSTRAINT registration_team_tournament_id_not_null NOT NULL,
    workspace_id bigint CONSTRAINT registration_team_workspace_id_not_null NOT NULL,
    name character varying(255) CONSTRAINT registration_team_name_not_null NOT NULL,
    name_normalized character varying(255) CONSTRAINT registration_team_name_normalized_not_null NOT NULL,
    image_url character varying(255),
    captain_registration_id bigint,
    status character varying(16) DEFAULT 'forming'::character varying CONSTRAINT registration_team_status_not_null NOT NULL,
    exported_team_id bigint,
    exported_at timestamp with time zone,
    export_status character varying(32),
    export_error text,
    deleted_at timestamp with time zone,
    deleted_by bigint,
    invite_cap_reset_at timestamp with time zone,
    invite_cap_reset_by bigint,
    admission character varying(16) DEFAULT 'pending'::character varying CONSTRAINT registration_team_admission_not_null NOT NULL,
    rejection_reason text,
    organizer_notes text,
    roster_locked_at timestamp with time zone,
    roster_locked_by bigint,
    subscription_covered_at timestamp with time zone,
    subscription_covered_by bigint,
    subscription_provider character varying(32),
    subscription_tier_rank integer,
    subscription_expires_at timestamp with time zone,
    registration_node_id bigint NOT NULL,
    CONSTRAINT registration_team_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_registration_team_tournament_id ON registration.team USING btree (tournament_id);
CREATE INDEX ix_registration_team_workspace_id ON registration.team USING btree (workspace_id);
CREATE INDEX ix_registration_team_captain_registration_id ON registration.team USING btree (captain_registration_id);
CREATE INDEX ix_registration_team_exported_team_id ON registration.team USING btree (exported_team_id);
CREATE UNIQUE INDEX uq_registration_team_name_active ON registration.team USING btree (tournament_id, name_normalized) WHERE (deleted_at IS NULL);
CREATE INDEX ix_registration_team_tournament_status ON registration.team USING btree (tournament_id, status) WHERE (deleted_at IS NULL);
CREATE INDEX ix_team_registration_node_id ON registration.team USING btree (registration_node_id);

CREATE TABLE registration.team_invite (
    id bigserial CONSTRAINT registration_team_invite_id_not_null NOT NULL,
    created_at timestamp with time zone DEFAULT now() CONSTRAINT registration_team_invite_created_at_not_null NOT NULL,
    updated_at timestamp with time zone,
    team_id bigint CONSTRAINT registration_team_invite_team_id_not_null NOT NULL,
    slot_code character varying(16) CONSTRAINT registration_team_invite_slot_code_not_null NOT NULL,
    is_substitute boolean DEFAULT false CONSTRAINT registration_team_invite_is_substitute_not_null NOT NULL,
    target_auth_user_id bigint,
    token_sha256 character varying(64),
    expires_at timestamp with time zone,
    state character varying(16) DEFAULT 'pending'::character varying CONSTRAINT registration_team_invite_state_not_null NOT NULL,
    invited_by bigint,
    invited_at timestamp with time zone DEFAULT now() CONSTRAINT registration_team_invite_invited_at_not_null NOT NULL,
    accepted_at timestamp with time zone,
    accepted_registration_id bigint,
    revoked_by bigint,
    revoked_at timestamp with time zone,
    revoked_by_organizer boolean DEFAULT false CONSTRAINT registration_team_invite_revoked_by_organizer_not_null NOT NULL,
    CONSTRAINT registration_team_invite_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_registration_team_invite_team_id ON registration.team_invite USING btree (team_id);
CREATE INDEX ix_registration_team_invite_target_auth_user_id ON registration.team_invite USING btree (target_auth_user_id);
CREATE INDEX ix_registration_team_invite_team_state ON registration.team_invite USING btree (team_id, state);
CREATE UNIQUE INDEX uq_registration_team_invite_token ON registration.team_invite USING btree (token_sha256) WHERE (token_sha256 IS NOT NULL);

CREATE TABLE roster.format_role_rule (
    team_format_id bigint NOT NULL,
    dimension_id bigint NOT NULL,
    role_id bigint NOT NULL,
    hard_min integer,
    hard_max integer,
    recommended_min integer,
    recommended_max integer,
    include_descendants boolean DEFAULT true NOT NULL,
    CONSTRAINT ck_frr_hard CHECK (((hard_min IS NULL) OR (hard_max IS NULL) OR (hard_min <= hard_max))),
    CONSTRAINT ck_frr_nonnegative CHECK (((hard_min >= 0) AND (hard_max >= 0) AND (recommended_min >= 0) AND (recommended_max >= 0))),
    CONSTRAINT ck_frr_recommended CHECK (((recommended_min IS NULL) OR (recommended_max IS NULL) OR (recommended_min <= recommended_max))),
    CONSTRAINT format_role_rule_pkey PRIMARY KEY (team_format_id, role_id)
);
CREATE INDEX ix_roster_format_role_rule_role_id ON roster.format_role_rule USING btree (role_id);

CREATE TABLE roster.team_format (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    discipline character varying(32) NOT NULL,
    tournament_id bigint,
    custom_game_id bigint,
    preset_code character varying(64),
    name character varying(128) NOT NULL,
    starter_min integer NOT NULL,
    starter_max integer NOT NULL,
    substitute_min integer DEFAULT 0 NOT NULL,
    substitute_max integer DEFAULT 0 NOT NULL,
    CONSTRAINT ck_team_format_owner CHECK ((num_nonnulls(tournament_id, custom_game_id) <= 1)),
    CONSTRAINT ck_team_format_sizes CHECK (((1 <= starter_min) AND (starter_min <= starter_max) AND (0 <= substitute_min) AND (substitute_min <= substitute_max))),
    CONSTRAINT team_format_pkey PRIMARY KEY (id),
    CONSTRAINT uq_team_format_key UNIQUE (id, discipline),
    CONSTRAINT uq_team_format_tournament UNIQUE (tournament_id),
    CONSTRAINT uq_team_format_custom_game UNIQUE (custom_game_id)
);
CREATE UNIQUE INDEX uq_team_format_workspace_default ON roster.team_format USING btree (workspace_id, discipline) WHERE ((tournament_id IS NULL) AND (custom_game_id IS NULL));

CREATE TABLE roster.team_format_dimension (
    team_format_id bigint NOT NULL,
    discipline character varying(32) NOT NULL,
    dimension_id bigint NOT NULL,
    mode character varying(16) NOT NULL,
    player_min_assignments integer,
    player_max_assignments integer,
    CONSTRAINT ck_tfd_assignments CHECK (((player_min_assignments IS NULL) OR (player_max_assignments IS NULL) OR (player_min_assignments <= player_max_assignments))),
    CONSTRAINT ck_tfd_mode CHECK ((mode IN ('off', 'informational', 'preference', 'enforced'))),
    CONSTRAINT team_format_dimension_pkey PRIMARY KEY (team_format_id, dimension_id)
);

CREATE TABLE stats.discord_channel (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    channel_id bigint NOT NULL,
    channel_name character varying(100),
    is_active boolean NOT NULL,
    last_scanned_message_id bigint,
    CONSTRAINT discord_channel_pkey PRIMARY KEY (id),
    CONSTRAINT discord_channel_tournament_id_key UNIQUE (tournament_id)
);
CREATE UNIQUE INDEX ix_stats_discord_channel_channel_id ON stats.discord_channel USING btree (channel_id);

CREATE TABLE stats.event (
    id bigserial NOT NULL,
    match_id bigint NOT NULL,
    segment smallint DEFAULT 0 NOT NULL,
    t double precision NOT NULL,
    type_id smallint CONSTRAINT event_type_id_not_null1 NOT NULL,
    actor_member_id bigint,
    actor_team_id bigint,
    target_member_id bigint,
    target_team_id bigint,
    entity_id bigint,
    related_entity_id bigint,
    entity_kind character varying(16) DEFAULT 'character'::character varying NOT NULL,
    data jsonb,
    CONSTRAINT event_entity_kind_check CHECK (((entity_kind)::text = 'character'::text)),
    CONSTRAINT event_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_event_match ON stats.event USING btree (match_id, t);

CREATE TABLE stats.event_type (
    id smallint GENERATED ALWAYS AS IDENTITY NOT NULL,
    discipline character varying(32) NOT NULL,
    code character varying(64) NOT NULL,
    name character varying(128) NOT NULL,
    active boolean DEFAULT true NOT NULL,
    CONSTRAINT event_type_pkey PRIMARY KEY (id),
    CONSTRAINT uq_event_type_code UNIQUE (discipline, code)
);

CREATE TABLE stats.ingest_job (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    discipline character varying(32) NOT NULL,
    source_kind character varying(32) NOT NULL,
    external_id character varying(128),
    content_hash character(64),
    raw_status character varying(16) DEFAULT 'available'::character varying NOT NULL,
    filename character varying(500),
    raw_ref character varying(512) NOT NULL,
    document_ref character varying(512),
    status character varying(16) NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    error_message text,
    uploader_user_id bigint,
    api_key_id bigint,
    hint_tournament_id bigint,
    hint_encounter_id bigint,
    hint_encounter_game_id bigint,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    lobby_encounter_id integer,
    CONSTRAINT ck_ingest_job_available_hash CHECK ((((raw_status)::text <> 'available'::text) OR (content_hash IS NOT NULL))),
    CONSTRAINT ck_ingest_job_raw_status CHECK ((raw_status IN ('available', 'missing', 'conflict', 'unverified'))),
    CONSTRAINT ingest_job_status_check CHECK ((status IN ('pending', 'processing', 'awaiting_link', 'done', 'failed'))),
    CONSTRAINT ingest_job_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX uq_ingest_job_external ON stats.ingest_job USING btree (workspace_id, source_kind, external_id) WHERE (external_id IS NOT NULL);
CREATE UNIQUE INDEX uq_ingest_job_hash ON stats.ingest_job USING btree (workspace_id, content_hash) WHERE (external_id IS NULL);
CREATE INDEX ix_ingest_job_status ON stats.ingest_job USING btree (status, created_at);
CREATE INDEX ix_ingest_job_uploader ON stats.ingest_job USING btree (uploader_user_id);
CREATE INDEX ix_ingest_job_api_key ON stats.ingest_job USING btree (api_key_id);
CREATE INDEX ix_ingest_job_tournament ON stats.ingest_job USING btree (hint_tournament_id);
CREATE INDEX ix_ingest_job_encounter ON stats.ingest_job USING btree (hint_encounter_id);
CREATE INDEX ix_ingest_job_game ON stats.ingest_job USING btree (hint_encounter_game_id);

CREATE TABLE stats.match (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    discipline character varying(32) NOT NULL,
    encounter_id bigint NOT NULL,
    source_map_index integer,
    encounter_game_id bigint,
    ingest_job_id bigint,
    revision integer DEFAULT 1 NOT NULL,
    played_at timestamp with time zone,
    duration_s double precision,
    map_entity_id bigint NOT NULL,
    map_kind character varying(16) DEFAULT 'map'::character varying NOT NULL,
    mode_entity_id bigint,
    mode_kind character varying(16) DEFAULT 'mode'::character varying NOT NULL,
    CONSTRAINT ck_stats_match_mode_kind CHECK (((mode_kind)::text = 'mode'::text)),
    CONSTRAINT match_map_kind_check CHECK (((map_kind)::text = 'map'::text)),
    CONSTRAINT match_pkey PRIMARY KEY (id),
    CONSTRAINT uq_stats_match_game UNIQUE (encounter_game_id),
    CONSTRAINT uq_stats_match_owner UNIQUE (id, encounter_id)
);
CREATE INDEX ix_stats_match_ingest_job ON stats.match USING btree (ingest_job_id);
CREATE INDEX ix_stats_match_workspace ON stats.match USING btree (workspace_id);
CREATE INDEX ix_stats_match_encounter ON stats.match USING btree (encounter_id);

CREATE TABLE stats.match_fetch (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    discipline character varying(32) NOT NULL,
    source_kind character varying(32) NOT NULL,
    external_id character varying(128) NOT NULL,
    hint_tournament_id bigint,
    hint_encounter_id bigint NOT NULL,
    hint_encounter_game_id bigint NOT NULL,
    requested_by_user_id bigint,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    ingest_job_id bigint,
    CONSTRAINT ck_match_fetch_status CHECK ((status IN ('pending', 'done', 'failed'))),
    CONSTRAINT match_fetch_pkey PRIMARY KEY (id),
    CONSTRAINT uq_match_fetch_game UNIQUE (source_kind, external_id, hint_encounter_game_id)
);
CREATE INDEX ix_match_fetch_due ON stats.match_fetch USING btree (status, next_attempt_at);
CREATE INDEX ix_match_fetch_workspace_external ON stats.match_fetch USING btree (workspace_id, source_kind, external_id);
CREATE INDEX ix_match_fetch_encounter ON stats.match_fetch USING btree (hint_encounter_id);

CREATE TABLE stats.match_line (
    match_id bigint NOT NULL,
    encounter_team_id bigint NOT NULL,
    workspace_member_id bigint,
    entity_id bigint,
    entity_kind character varying(16) DEFAULT 'character'::character varying NOT NULL,
    "values" double precision[] NOT NULL,
    CONSTRAINT ck_match_line_entity_kind CHECK (((entity_kind)::text = 'character'::text)),
    CONSTRAINT ck_match_line_not_team_total CHECK (((workspace_member_id IS NOT NULL) OR (entity_id IS NOT NULL))),
    CONSTRAINT uq_match_line UNIQUE NULLS NOT DISTINCT (match_id, workspace_member_id, entity_id, encounter_team_id)
);
CREATE INDEX ix_match_line_member ON stats.match_line USING btree (workspace_member_id, entity_id);

CREATE TABLE stats.match_player (
    match_id bigint NOT NULL,
    encounter_team_id bigint NOT NULL,
    workspace_member_id bigint NOT NULL,
    handle_snapshot character varying(255) NOT NULL,
    observed_role_id bigint,
    CONSTRAINT match_player_pkey PRIMARY KEY (match_id, workspace_member_id)
);
CREATE INDEX ix_match_player_member ON stats.match_player USING btree (workspace_member_id);
CREATE INDEX ix_match_player_observed_role ON stats.match_player USING btree (observed_role_id);

CREATE TABLE stats.match_search (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    discipline character varying(32) NOT NULL,
    encounter_id bigint NOT NULL,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    external_id character varying(128),
    CONSTRAINT ck_match_search_status CHECK ((status IN ('pending', 'found', 'not_found', 'stopped'))),
    CONSTRAINT match_search_pkey PRIMARY KEY (id),
    CONSTRAINT uq_match_search_encounter UNIQUE (encounter_id)
);
CREATE INDEX ix_match_search_due ON stats.match_search USING btree (status, next_attempt_at);

CREATE TABLE stats.match_team (
    match_id bigint NOT NULL,
    encounter_id bigint NOT NULL,
    encounter_team_id bigint NOT NULL,
    source_position integer NOT NULL,
    "values" double precision[],
    CONSTRAINT ck_match_team_source_position CHECK ((source_position >= 1)),
    CONSTRAINT match_team_pkey PRIMARY KEY (match_id, encounter_team_id),
    CONSTRAINT uq_match_team_source_position UNIQUE (match_id, source_position)
);
CREATE INDEX ix_match_team_encounter_team ON stats.match_team USING btree (encounter_team_id, encounter_id);

CREATE TABLE stats.recap_invitation (
    owner_id bigint NOT NULL,
    year integer NOT NULL,
    CONSTRAINT recap_invitation_pkey PRIMARY KEY (owner_id, year)
);

CREATE TABLE stats.recap_profile (
    year integer NOT NULL,
    player_id bigint NOT NULL,
    stories jsonb NOT NULL,
    CONSTRAINT recap_profile_pkey PRIMARY KEY (year, player_id)
);

CREATE TABLE stats.recap_season (
    year integer NOT NULL,
    built_on date NOT NULL,
    scopes jsonb NOT NULL,
    announced boolean DEFAULT false NOT NULL,
    CONSTRAINT recap_season_pkey PRIMARY KEY (year)
);

CREATE TABLE stats.recap_share (
    owner_id bigint NOT NULL,
    year integer NOT NULL,
    scope character varying(20) NOT NULL,
    kind character varying(8) NOT NULL,
    player_id bigint NOT NULL,
    token character varying(32) NOT NULL,
    card jsonb NOT NULL,
    CONSTRAINT ck_recap_share_kind CHECK ((kind IN ('personal', 'awards', 'duo'))),
    CONSTRAINT recap_share_pkey PRIMARY KEY (owner_id, year, scope, kind),
    CONSTRAINT recap_share_token_key UNIQUE (token)
);

CREATE TABLE stats.round_line (
    match_id bigint NOT NULL,
    encounter_team_id bigint NOT NULL,
    workspace_member_id bigint,
    entity_id bigint,
    segment smallint NOT NULL,
    entity_kind character varying(16) DEFAULT 'character'::character varying NOT NULL,
    "values" double precision[] NOT NULL,
    CONSTRAINT ck_round_line_entity_kind CHECK (((entity_kind)::text = 'character'::text)),
    CONSTRAINT ck_round_line_segment CHECK ((segment >= 1)),
    CONSTRAINT uq_round_line UNIQUE NULLS NOT DISTINCT (match_id, segment, workspace_member_id, entity_id, encounter_team_id)
);

CREATE TABLE stats.segment (
    match_id bigint NOT NULL,
    segment smallint NOT NULL,
    kind character varying(16) NOT NULL,
    attrs jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT segment_segment_check CHECK ((segment >= 1)),
    CONSTRAINT segment_pkey PRIMARY KEY (match_id, segment)
);

CREATE TABLE stats.stat_baseline (
    id bigserial NOT NULL,
    formula_version character varying(64) NOT NULL,
    role_id bigint NOT NULL,
    rank_bucket smallint DEFAULT '-1'::integer NOT NULL,
    stat_id smallint NOT NULL,
    mean double precision NOT NULL,
    std double precision NOT NULL,
    meta jsonb,
    computed_at timestamp with time zone DEFAULT now() NOT NULL,
    entity_id bigint,
    CONSTRAINT stat_baseline_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_stat_baseline_role ON stats.stat_baseline USING btree (role_id);
ALTER TABLE stats.stat_baseline ADD CONSTRAINT uq_stat_baseline UNIQUE NULLS NOT DISTINCT (formula_version, role_id, rank_bucket, stat_id, entity_id);

CREATE TABLE stats.stat_def (
    id smallint GENERATED ALWAYS AS IDENTITY NOT NULL,
    discipline character varying(32) NOT NULL,
    code character varying(64) NOT NULL,
    name character varying(128) NOT NULL,
    value_format character varying(16) NOT NULL,
    aggregation character varying(8) NOT NULL,
    stat_group character varying(32),
    active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    slot smallint NOT NULL,
    CONSTRAINT stat_def_aggregation_check CHECK ((aggregation IN ('sum', 'max', 'min', 'avg', 'last'))),
    CONSTRAINT stat_def_pkey PRIMARY KEY (id),
    CONSTRAINT uq_stat_def_code UNIQUE (discipline, code),
    CONSTRAINT uq_stat_def_slot UNIQUE (discipline, slot)
);

CREATE TABLE stream.cast_asset (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    kind character varying(8) NOT NULL,
    name character varying(200) NOT NULL,
    key character varying(300) NOT NULL,
    content_type character varying(64) NOT NULL,
    size_bytes integer NOT NULL,
    CONSTRAINT ck_stream_cast_asset_kind CHECK ((kind IN ('image', 'video', 'font'))),
    CONSTRAINT cast_asset_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_stream_cast_asset_workspace_id ON stream.cast_asset USING btree (workspace_id);

CREATE TABLE stream.cast_match (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    tournament_id bigint NOT NULL,
    encounter_id bigint NOT NULL,
    started_at timestamp with time zone NOT NULL,
    ended_at timestamp with time zone,
    broadcast_started_at timestamp with time zone,
    CONSTRAINT cast_match_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_stream_cast_match_workspace_id ON stream.cast_match USING btree (workspace_id);
CREATE INDEX ix_stream_cast_match_encounter_id ON stream.cast_match USING btree (encounter_id);
CREATE INDEX ix_stream_cast_match_tournament_started ON stream.cast_match USING btree (tournament_id, started_at);
CREATE UNIQUE INDEX uq_stream_cast_match_on_air ON stream.cast_match USING btree (workspace_id) WHERE (ended_at IS NULL);

CREATE TABLE stream.cast_moment (
    id bigserial NOT NULL,
    workspace_id bigint NOT NULL,
    encounter_id bigint NOT NULL,
    at timestamp with time zone NOT NULL,
    kind character varying(8) NOT NULL,
    player character varying(64),
    kills integer,
    streak character varying(200),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT ck_stream_cast_moment_kind CHECK ((kind IN ('caster', 'kills'))),
    CONSTRAINT cast_moment_pkey PRIMARY KEY (id),
    CONSTRAINT uq_stream_cast_moment_streak UNIQUE (encounter_id, streak)
);
CREATE INDEX ix_stream_cast_moment_workspace_id ON stream.cast_moment USING btree (workspace_id);
CREATE INDEX ix_stream_cast_moment_encounter_at ON stream.cast_moment USING btree (encounter_id, at);

CREATE TABLE stream.cast_state (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    tournament_id bigint,
    encounter_id bigint,
    next_encounter_id bigint,
    scene character varying(16),
    scene_command integer DEFAULT 0 NOT NULL,
    scene_at timestamp with time zone,
    pause_until timestamp with time zone,
    swapped boolean DEFAULT false NOT NULL,
    marks jsonb DEFAULT '{}'::jsonb NOT NULL,
    revision integer DEFAULT 0 NOT NULL,
    lobby character varying(8),
    next_lobby character varying(8),
    wait_until timestamp with time zone,
    invite_tag character varying(64),
    caster_hosts boolean DEFAULT false NOT NULL,
    banner jsonb,
    live_logs jsonb DEFAULT '{}'::jsonb NOT NULL,
    replay_command integer DEFAULT 0 NOT NULL,
    casters jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT ck_stream_cast_state_lobby CHECK ((lobby IN ('joined', 'released'))),
    CONSTRAINT ck_stream_cast_state_next_lobby CHECK ((next_lobby IN ('joined', 'released'))),
    CONSTRAINT cast_state_pkey PRIMARY KEY (id),
    CONSTRAINT cast_state_workspace_id_key UNIQUE (workspace_id)
);
CREATE INDEX ix_stream_cast_state_tournament_id ON stream.cast_state USING btree (tournament_id);
CREATE INDEX ix_stream_cast_state_encounter_id ON stream.cast_state USING btree (encounter_id);
CREATE INDEX ix_stream_cast_state_next_encounter_id ON stream.cast_state USING btree (next_encounter_id);

CREATE TABLE stream.cast_style (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    name character varying(80) NOT NULL,
    document jsonb NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    CONSTRAINT cast_style_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_stream_cast_style_workspace_id ON stream.cast_style USING btree (workspace_id);

CREATE TABLE stream.cast_tournament_style (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    style_id bigint,
    theme character varying(16),
    CONSTRAINT ck_stream_cast_tournament_style_one_look CHECK (((theme IS NULL) OR (style_id IS NULL))),
    CONSTRAINT cast_tournament_style_pkey PRIMARY KEY (id),
    CONSTRAINT cast_tournament_style_tournament_id_key UNIQUE (tournament_id)
);
CREATE INDEX ix_stream_cast_tournament_style_style_id ON stream.cast_tournament_style USING btree (style_id);

CREATE TABLE stream.session (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    user_id bigint,
    channel character varying(64) NOT NULL,
    broadcaster_id character varying(32) NOT NULL,
    stream_id character varying(32) NOT NULL,
    started_at timestamp with time zone NOT NULL,
    last_seen_at timestamp with time zone NOT NULL,
    vod_id character varying(32),
    vod_checked_at timestamp with time zone,
    vod_gone_at timestamp with time zone,
    CONSTRAINT session_pkey PRIMARY KEY (id),
    CONSTRAINT uq_stream_session_tournament_stream UNIQUE (tournament_id, stream_id)
);
CREATE INDEX ix_stream_session_tournament_started ON stream.session USING btree (tournament_id, started_at);

CREATE TABLE subscriptions.check_log (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint,
    auth_user_id bigint,
    provider character varying(32) NOT NULL,
    state character varying(16) NOT NULL,
    tier_rank integer,
    tier_label character varying(64),
    source character varying(32) DEFAULT 'scheduled'::character varying NOT NULL,
    mechanism character varying(32),
    reason character varying(64),
    error text,
    CONSTRAINT check_log_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_subscription_check_log_created_at ON subscriptions.check_log USING btree (created_at);
CREATE INDEX ix_subscription_check_log_state_created ON subscriptions.check_log USING btree (state, created_at);
CREATE INDEX ix_subscription_check_log_user_created ON subscriptions.check_log USING btree (auth_user_id, created_at);
CREATE INDEX ix_subscriptions_check_log_workspace_id ON subscriptions.check_log USING btree (workspace_id);

CREATE TABLE subscriptions.entitlement (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    auth_user_id bigint NOT NULL,
    provider character varying(32) NOT NULL,
    state character varying(16) DEFAULT 'unknown'::character varying NOT NULL,
    tier_rank integer,
    tier_label character varying(64),
    source character varying(32),
    checked_at timestamp with time zone,
    expires_at timestamp with time zone,
    evidence_json json,
    CONSTRAINT entitlement_pkey PRIMARY KEY (id),
    CONSTRAINT uq_subscription_entitlement_scope UNIQUE (workspace_id, auth_user_id, provider)
);
CREATE INDEX ix_subscription_entitlement_workspace_provider ON subscriptions.entitlement USING btree (workspace_id, provider);
CREATE INDEX ix_subscriptions_entitlement_auth_user_id ON subscriptions.entitlement USING btree (auth_user_id);
CREATE INDEX ix_subscriptions_entitlement_workspace_id ON subscriptions.entitlement USING btree (workspace_id);

CREATE TABLE subscriptions.provider_config (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    provider character varying(32) NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    config_json json DEFAULT '{}'::json NOT NULL,
    CONSTRAINT provider_config_pkey PRIMARY KEY (id),
    CONSTRAINT uq_subscription_config_workspace_provider UNIQUE (workspace_id, provider)
);
CREATE INDEX ix_subscriptions_provider_config_workspace_id ON subscriptions.provider_config USING btree (workspace_id);

CREATE TABLE subscriptions.requirement (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    name character varying(64) DEFAULT 'default'::character varying NOT NULL,
    requirement_json json DEFAULT '{}'::json NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    CONSTRAINT requirement_pkey PRIMARY KEY (id),
    CONSTRAINT uq_subscription_requirement_workspace_name UNIQUE (workspace_id, name)
);
CREATE INDEX ix_subscriptions_requirement_workspace_id ON subscriptions.requirement USING btree (workspace_id);
CREATE UNIQUE INDEX uq_subscription_requirement_one_default ON subscriptions.requirement USING btree (workspace_id) WHERE is_default;

CREATE TABLE tournament.bracket_encounter (
    encounter_id bigint NOT NULL,
    tournament_id bigint NOT NULL,
    stage_id bigint,
    stage_item_id bigint,
    round integer NOT NULL,
    CONSTRAINT bracket_encounter_pkey PRIMARY KEY (encounter_id)
);
CREATE INDEX ix_bracket_encounter_stage_id ON tournament.bracket_encounter USING btree (stage_id);
CREATE INDEX ix_bracket_encounter_stage_item_id ON tournament.bracket_encounter USING btree (stage_item_id);

CREATE TABLE tournament.challonge_match_mapping (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    source_id bigint NOT NULL,
    challonge_match_id integer NOT NULL,
    encounter_id bigint NOT NULL,
    CONSTRAINT challonge_match_mapping_pkey PRIMARY KEY (id),
    CONSTRAINT uq_challonge_match_mapping_source_match UNIQUE (source_id, challonge_match_id),
    CONSTRAINT uq_challonge_match_mapping_source_encounter UNIQUE (source_id, encounter_id)
);
CREATE INDEX ix_challonge_match_mapping_encounter ON tournament.challonge_match_mapping USING btree (encounter_id);
CREATE INDEX ix_challonge_match_mapping_source ON tournament.challonge_match_mapping USING btree (source_id);

CREATE TABLE tournament.challonge_participant_mapping (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    source_id bigint NOT NULL,
    challonge_participant_id integer NOT NULL,
    team_id bigint NOT NULL,
    CONSTRAINT challonge_participant_mapping_pkey PRIMARY KEY (id),
    CONSTRAINT uq_challonge_participant_mapping_source_participant UNIQUE (source_id, challonge_participant_id)
);
CREATE INDEX ix_challonge_participant_mapping_source ON tournament.challonge_participant_mapping USING btree (source_id);
CREATE INDEX ix_challonge_participant_mapping_team ON tournament.challonge_participant_mapping USING btree (team_id);

CREATE TABLE tournament.challonge_source (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    stage_id bigint,
    stage_item_id bigint,
    challonge_tournament_id integer NOT NULL,
    slug character varying,
    source_type character varying(32) NOT NULL,
    CONSTRAINT challonge_source_pkey PRIMARY KEY (id),
    CONSTRAINT uq_challonge_source_tournament_challonge UNIQUE (tournament_id, challonge_tournament_id)
);
CREATE INDEX ix_challonge_source_stage ON tournament.challonge_source USING btree (stage_id);
CREATE INDEX ix_challonge_source_stage_item ON tournament.challonge_source USING btree (stage_item_id);
CREATE INDEX ix_challonge_source_tournament ON tournament.challonge_source USING btree (tournament_id);

CREATE TABLE tournament.challonge_sync_log (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    source_id bigint,
    direction character varying(10) NOT NULL,
    operation character varying(32),
    entity_type character varying(32) NOT NULL,
    entity_id integer,
    challonge_id integer,
    status character varying(16) NOT NULL,
    conflict_type character varying(32),
    payload_json json,
    before_json json,
    after_json json,
    error_message text,
    CONSTRAINT challonge_sync_log_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_challonge_sync_log_tournament_created ON tournament.challonge_sync_log USING btree (tournament_id, created_at DESC);
CREATE INDEX ix_tournament_challonge_sync_log_source_id ON tournament.challonge_sync_log USING btree (source_id);
CREATE INDEX ix_tournament_challonge_sync_log_tournament_id ON tournament.challonge_sync_log USING btree (tournament_id);

CREATE TABLE tournament.computation_job (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    kind character varying(16) NOT NULL,
    operation character varying(48) NOT NULL,
    tournament_id bigint NOT NULL,
    stage_id bigint,
    stage_item_id bigint,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    payload_json json DEFAULT '{}'::json NOT NULL,
    result_json json,
    error text,
    requested_by_user_id bigint,
    idempotency_key character varying(255) NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    CONSTRAINT computation_job_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_tournament_computation_job_requested_by_user_id ON tournament.computation_job USING btree (requested_by_user_id);
CREATE INDEX ix_tournament_computation_job_stage_id ON tournament.computation_job USING btree (stage_id);
CREATE INDEX ix_tournament_computation_job_stage_item_id ON tournament.computation_job USING btree (stage_item_id);
CREATE INDEX ix_tournament_computation_job_tournament_kind ON tournament.computation_job USING btree (tournament_id, kind);
CREATE UNIQUE INDEX uq_tournament_computation_job_active_key ON tournament.computation_job USING btree (idempotency_key) WHERE (status IN ('pending', 'running'));

CREATE TABLE tournament.encounter_link (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    source_encounter_id bigint NOT NULL,
    target_encounter_id bigint NOT NULL,
    tournament_id bigint NOT NULL,
    source_position integer NOT NULL,
    target_slot integer NOT NULL,
    CONSTRAINT ck_link_not_self CHECK ((source_encounter_id <> target_encounter_id)),
    CONSTRAINT ck_link_positions CHECK (((source_position >= 1) AND (target_slot >= 1))),
    CONSTRAINT encounter_link_pkey PRIMARY KEY (id),
    CONSTRAINT uq_link_source_position UNIQUE (source_encounter_id, source_position),
    CONSTRAINT uq_link_target_slot UNIQUE (target_encounter_id, target_slot)
);

CREATE TABLE tournament.encounter_report_form (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    built_in_fields_json json DEFAULT '{}'::json NOT NULL,
    custom_fields_json json DEFAULT '[]'::json NOT NULL,
    CONSTRAINT encounter_report_form_pkey PRIMARY KEY (id),
    CONSTRAINT uq_encounter_report_form_tournament UNIQUE (tournament_id)
);
CREATE INDEX ix_tournament_encounter_report_form_tournament_id ON tournament.encounter_report_form USING btree (tournament_id);

CREATE TABLE tournament.encounter_saved_view (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    auth_user_id bigint NOT NULL,
    name character varying(80) NOT NULL,
    filters_json json NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    CONSTRAINT encounter_saved_view_pkey PRIMARY KEY (id),
    CONSTRAINT uq_encounter_saved_view_workspace_user_name UNIQUE (workspace_id, auth_user_id, name)
);
CREATE INDEX ix_encounter_saved_view_workspace_user ON tournament.encounter_saved_view USING btree (workspace_id, auth_user_id);
CREATE INDEX ix_tournament_encounter_saved_view_auth_user_id ON tournament.encounter_saved_view USING btree (auth_user_id);
CREATE INDEX ix_tournament_encounter_saved_view_workspace_id ON tournament.encounter_saved_view USING btree (workspace_id);

CREATE TABLE tournament.flow_edge (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    source_node_id bigint NOT NULL,
    source_port character varying(32) NOT NULL,
    target_node_id bigint NOT NULL,
    target_port character varying(32) NOT NULL,
    CONSTRAINT flow_edge_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_flow_edge_tournament_id ON tournament.flow_edge USING btree (tournament_id);
CREATE INDEX ix_flow_edge_source_node_id ON tournament.flow_edge USING btree (source_node_id);
CREATE INDEX ix_flow_edge_target_node_id ON tournament.flow_edge USING btree (target_node_id);

CREATE TABLE tournament.flow_node (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    kind character varying(16) NOT NULL,
    name character varying NOT NULL,
    status character varying(16) NOT NULL,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    stage_id bigint,
    position_x double precision DEFAULT '0'::double precision NOT NULL,
    position_y double precision DEFAULT '0'::double precision NOT NULL,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    reopened_at timestamp with time zone,
    CONSTRAINT ck_flow_node_kind CHECK ((kind IN ('registration', 'formation', 'stage', 'filter', 'merge', 'split', 'aggregate', 'leaderboard'))),
    CONSTRAINT ck_flow_node_stage_id CHECK ((((kind)::text = 'stage'::text) = (stage_id IS NOT NULL))),
    CONSTRAINT flow_node_pkey PRIMARY KEY (id),
    CONSTRAINT uq_flow_node_stage_id UNIQUE (stage_id)
);
CREATE INDEX ix_flow_node_tournament_id ON tournament.flow_node USING btree (tournament_id);

CREATE TABLE tournament.flow_node_result (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    node_id bigint NOT NULL,
    port character varying(32) NOT NULL,
    rank integer NOT NULL,
    workspace_member_id bigint,
    team_id bigint,
    stage_item_id bigint,
    item_rank integer,
    score numeric,
    tie_group integer,
    breakdown jsonb,
    state character varying(16) NOT NULL,
    role character varying(32),
    CONSTRAINT ck_flow_node_result_one_participant CHECK ((num_nonnulls(workspace_member_id, team_id) = 1)),
    CONSTRAINT ck_flow_node_result_rank CHECK ((rank >= 1)),
    CONSTRAINT ck_flow_node_result_state CHECK ((state IN ('tentative', 'final'))),
    CONSTRAINT flow_node_result_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX uq_flow_node_result_team ON tournament.flow_node_result USING btree (node_id, port, team_id) WHERE (team_id IS NOT NULL);
CREATE INDEX ix_flow_node_result_node_id ON tournament.flow_node_result USING btree (node_id);
CREATE UNIQUE INDEX uq_flow_node_result_member ON tournament.flow_node_result USING btree (node_id, port, workspace_member_id, role) NULLS NOT DISTINCT WHERE (workspace_member_id IS NOT NULL);

CREATE TABLE tournament.flow_node_schedule (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    node_id bigint NOT NULL,
    phase character varying(16) NOT NULL,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone,
    CONSTRAINT ck_flow_node_schedule_phase CHECK ((phase IN ('open', 'check_in', 'start'))),
    CONSTRAINT ck_flow_node_schedule_window CHECK (((ends_at IS NULL) OR (ends_at > starts_at))),
    CONSTRAINT flow_node_schedule_pkey PRIMARY KEY (id),
    CONSTRAINT uq_flow_node_schedule_phase UNIQUE (node_id, phase)
);

CREATE TABLE tournament.participant_result (
    tournament_id bigint NOT NULL,
    workspace_member_id bigint NOT NULL,
    final_team_id bigint,
    placement integer,
    field_size integer NOT NULL,
    source_node_id bigint,
    CONSTRAINT participant_result_pkey PRIMARY KEY (tournament_id, workspace_member_id)
);
CREATE INDEX ix_participant_result_workspace_member_id ON tournament.participant_result USING btree (workspace_member_id);

CREATE TABLE tournament.pick_ban_config (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    kind encounter.pickbankind NOT NULL,
    stage_id bigint,
    round integer,
    mode tournament.pickbanmode DEFAULT 'pool'::tournament.pickbanmode NOT NULL,
    first_pick_rule tournament.pickbanfirstpickrule DEFAULT 'higher_seed'::tournament.pickbanfirstpickrule NOT NULL,
    first_ban_rotation tournament.pickbanrotation DEFAULT 'fixed'::tournament.pickbanrotation NOT NULL,
    ruleset_json json NOT NULL,
    third_place boolean DEFAULT false NOT NULL,
    stage_type tournament.stagetype,
    CONSTRAINT ck_pick_ban_config_round_requires_stage CHECK (((round IS NULL) OR (stage_id IS NOT NULL))),
    CONSTRAINT ck_pick_ban_config_third_place_requires_round CHECK (((NOT third_place) OR (round IS NOT NULL))),
    CONSTRAINT pick_ban_config_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_tournament_pick_ban_config_tournament_id ON tournament.pick_ban_config USING btree (tournament_id);
CREATE UNIQUE INDEX uq_pick_ban_config_level ON tournament.pick_ban_config USING btree (tournament_id, kind, stage_id, round, third_place) NULLS NOT DISTINCT;

CREATE TABLE tournament.pick_ban_config_item (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    pick_ban_config_id bigint NOT NULL,
    item_id integer NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    CONSTRAINT pick_ban_config_item_pkey PRIMARY KEY (id),
    CONSTRAINT uq_pick_ban_config_item UNIQUE (pick_ban_config_id, item_id)
);
CREATE INDEX ix_tournament_pick_ban_config_item_item_id ON tournament.pick_ban_config_item USING btree (item_id);
CREATE INDEX ix_tournament_pick_ban_config_item_pick_ban_config_id ON tournament.pick_ban_config_item USING btree (pick_ban_config_id);

CREATE TABLE tournament.pick_ban_config_slot (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    pick_ban_config_id bigint NOT NULL,
    "position" integer NOT NULL,
    reserve_item_id integer,
    CONSTRAINT ck_pick_ban_config_slot_position_positive CHECK (("position" >= 1)),
    CONSTRAINT pick_ban_config_slot_pkey PRIMARY KEY (id),
    CONSTRAINT uq_pick_ban_config_slot_position UNIQUE (pick_ban_config_id, "position")
);
CREATE INDEX ix_tournament_pick_ban_config_slot_pick_ban_config_id ON tournament.pick_ban_config_slot USING btree (pick_ban_config_id);

CREATE TABLE tournament.pick_ban_config_slot_item (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    pick_ban_config_slot_id bigint NOT NULL,
    item_id integer NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    CONSTRAINT pick_ban_config_slot_item_pkey PRIMARY KEY (id),
    CONSTRAINT uq_pick_ban_config_slot_item UNIQUE (pick_ban_config_slot_id, item_id)
);
CREATE INDEX ix_tournament_pick_ban_config_slot_item_item_id ON tournament.pick_ban_config_slot_item USING btree (item_id);
CREATE INDEX ix_tournament_pick_ban_config_slot_item_pick_ban_config_slot_id ON tournament.pick_ban_config_slot_item USING btree (pick_ban_config_slot_id);

CREATE TABLE tournament.player (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    name character varying NOT NULL,
    rank integer,
    is_substitution boolean DEFAULT false NOT NULL,
    related_player_id bigint,
    tournament_id bigint NOT NULL,
    is_newcomer boolean DEFAULT false NOT NULL,
    is_newcomer_role boolean DEFAULT false NOT NULL,
    workspace_member_id bigint NOT NULL,
    team_id bigint NOT NULL,
    formation_node_id bigint,
    CONSTRAINT player_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_player_member_not_sub ON tournament.player USING btree (workspace_member_id, tournament_id) WHERE (is_substitution = false);
CREATE INDEX ix_player_related_player_id ON tournament.player USING btree (related_player_id);
CREATE INDEX ix_player_team_workspace_member ON tournament.player USING btree (team_id, workspace_member_id);
CREATE INDEX ix_player_workspace_member_tournament ON tournament.player USING btree (workspace_member_id, tournament_id);
CREATE INDEX ix_tournament_player_tournament_id ON tournament.player USING btree (tournament_id);
CREATE INDEX ix_player_formation_node_id ON tournament.player USING btree (formation_node_id);

CREATE TABLE tournament.player_role (
    player_id bigint NOT NULL,
    dimension_id bigint NOT NULL,
    role_id bigint NOT NULL,
    CONSTRAINT player_role_pkey PRIMARY KEY (player_id, role_id)
);
CREATE INDEX ix_tournament_player_role_role_id ON tournament.player_role USING btree (role_id);

CREATE TABLE tournament.player_standing (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    stage_id bigint NOT NULL,
    registration_id bigint,
    workspace_member_id bigint NOT NULL,
    display_name character varying(255) NOT NULL,
    role character varying(32) NOT NULL,
    rank integer NOT NULL,
    points double precision DEFAULT '0'::double precision NOT NULL,
    wins integer DEFAULT 0 NOT NULL,
    draws integer DEFAULT 0 NOT NULL,
    losses integer DEFAULT 0 NOT NULL,
    matches_played integer DEFAULT 0 NOT NULL,
    maps_won double precision DEFAULT '0'::double precision NOT NULL,
    maps_lost double precision DEFAULT '0'::double precision NOT NULL,
    buchholz double precision DEFAULT '0'::double precision NOT NULL,
    "position" integer,
    is_qualified boolean DEFAULT false NOT NULL,
    is_captain boolean DEFAULT false NOT NULL,
    is_pinned boolean DEFAULT false NOT NULL,
    start_rank integer NOT NULL,
    CONSTRAINT player_standing_pkey PRIMARY KEY (id),
    CONSTRAINT uq_player_standing_stage_member UNIQUE (stage_id, workspace_member_id)
);
CREATE INDEX ix_player_standing_tournament_id ON tournament.player_standing USING btree (tournament_id);

CREATE TABLE tournament.player_standing_pin (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    stage_id bigint NOT NULL,
    workspace_member_id bigint NOT NULL,
    "position" integer NOT NULL,
    CONSTRAINT ck_player_standing_pin_position CHECK (("position" >= 1)),
    CONSTRAINT player_standing_pin_pkey PRIMARY KEY (id),
    CONSTRAINT uq_player_standing_pin_stage_member UNIQUE (stage_id, workspace_member_id)
);

CREATE TABLE tournament.prediction (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    auth_user_id bigint NOT NULL,
    place smallint NOT NULL,
    team_id bigint NOT NULL,
    round smallint DEFAULT 1 NOT NULL,
    CONSTRAINT ck_prediction_place CHECK (((place >= 1) AND (place <= 3))),
    CONSTRAINT prediction_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_prediction_auth_user_id ON tournament.prediction USING btree (auth_user_id);
CREATE INDEX ix_prediction_team_id ON tournament.prediction USING btree (team_id);
ALTER TABLE tournament.prediction ADD CONSTRAINT uq_prediction_user_place UNIQUE (tournament_id, auth_user_id, round, place);
ALTER TABLE tournament.prediction ADD CONSTRAINT uq_prediction_user_team UNIQUE (tournament_id, auth_user_id, round, team_id);

CREATE TABLE tournament.recalculation_state (
    tournament_id bigint NOT NULL,
    requested_generation bigint DEFAULT '0'::bigint NOT NULL,
    completed_generation bigint DEFAULT '0'::bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    CONSTRAINT recalculation_state_pkey PRIMARY KEY (tournament_id)
);

CREATE TABLE tournament.scrim_room (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    token character varying(32) NOT NULL,
    label character varying(255) NOT NULL,
    workspace_id bigint NOT NULL,
    tournament_id bigint NOT NULL,
    stage_id bigint NOT NULL,
    encounter_id bigint NOT NULL,
    created_by_auth_user_id bigint NOT NULL,
    closed_at timestamp with time zone,
    CONSTRAINT scrim_room_pkey PRIMARY KEY (id),
    CONSTRAINT uq_scrim_room_encounter UNIQUE (encounter_id),
    CONSTRAINT uq_scrim_room_token UNIQUE (token)
);
CREATE INDEX ix_scrim_room_open_by_creator ON tournament.scrim_room USING btree (created_by_auth_user_id) WHERE (closed_at IS NULL);
CREATE INDEX ix_tournament_scrim_room_created_by_auth_user_id ON tournament.scrim_room USING btree (created_by_auth_user_id);
CREATE INDEX ix_tournament_scrim_room_encounter_id ON tournament.scrim_room USING btree (encounter_id);
CREATE INDEX ix_tournament_scrim_room_stage_id ON tournament.scrim_room USING btree (stage_id);
CREATE INDEX ix_tournament_scrim_room_tournament_id ON tournament.scrim_room USING btree (tournament_id);
CREATE INDEX ix_tournament_scrim_room_workspace_id ON tournament.scrim_room USING btree (workspace_id);

CREATE TABLE tournament.slug_redirect (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    old_slug character varying NOT NULL,
    tournament_id bigint NOT NULL,
    CONSTRAINT slug_redirect_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX ix_tournament_slug_redirect_old_slug ON tournament.slug_redirect USING btree (old_slug);
CREATE INDEX ix_tournament_slug_redirect_tournament_id ON tournament.slug_redirect USING btree (tournament_id);

CREATE TABLE tournament.stage (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    name character varying NOT NULL,
    description character varying,
    stage_type tournament.stagetype NOT NULL,
    max_rounds integer DEFAULT 5 NOT NULL,
    "order" integer NOT NULL,
    is_published boolean DEFAULT false NOT NULL,
    ranking_preset character varying,
    tiebreak_order character varying[],
    win_points double precision,
    draw_points double precision,
    loss_points double precision,
    swiss_bye_points double precision,
    de_grand_final_type character varying(16) DEFAULT 'no_reset'::character varying NOT NULL,
    seed_ranking character varying(16) DEFAULT 'slot'::character varying NOT NULL,
    best_of_default integer DEFAULT 3 NOT NULL,
    best_of_final integer,
    challonge_group_id bigint,
    bracket_template jsonb,
    scoring_rule_id bigint NOT NULL,
    swiss_qualify_wins integer,
    swiss_eliminate_losses integer,
    best_of_swiss_qualify integer,
    best_of_swiss_eliminate integer,
    pairing_mode character varying(16),
    playoff_team_count integer,
    qualification_locked_at timestamp with time zone,
    rank_win_delta integer,
    rank_loss_delta integer,
    third_place_match boolean DEFAULT false NOT NULL,
    CONSTRAINT ck_stage_best_of_default CHECK ((best_of_default >= 1)),
    CONSTRAINT ck_stage_best_of_final CHECK (((best_of_final IS NULL) OR (best_of_final >= 1))),
    CONSTRAINT ck_stage_best_of_swiss_eliminate CHECK (((best_of_swiss_eliminate IS NULL) OR (best_of_swiss_eliminate >= 1))),
    CONSTRAINT ck_stage_best_of_swiss_qualify CHECK (((best_of_swiss_qualify IS NULL) OR (best_of_swiss_qualify >= 1))),
    CONSTRAINT ck_stage_de_grand_final_type CHECK ((de_grand_final_type IN ('no_reset', 'with_reset'))),
    CONSTRAINT ck_stage_pairing_mode CHECK (((pairing_mode IS NULL) OR (pairing_mode IN ('score', 'balance')))),
    CONSTRAINT ck_stage_playoff_team_count CHECK (((playoff_team_count IS NULL) OR (playoff_team_count >= 1))),
    CONSTRAINT ck_stage_rank_loss_delta CHECK (((rank_loss_delta IS NULL) OR (rank_loss_delta >= 0))),
    CONSTRAINT ck_stage_rank_win_delta CHECK (((rank_win_delta IS NULL) OR (rank_win_delta >= 0))),
    CONSTRAINT ck_stage_seed_ranking CHECK ((seed_ranking IN ('slot', 'source', 'avg_sr', 'total_sr', 'random', 'cross', 'snake'))),
    CONSTRAINT ck_stage_swiss_eliminate_losses CHECK (((swiss_eliminate_losses IS NULL) OR (swiss_eliminate_losses >= 1))),
    CONSTRAINT ck_stage_swiss_qualify_wins CHECK (((swiss_qualify_wins IS NULL) OR (swiss_qualify_wins >= 1))),
    CONSTRAINT stage_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_tournament_stage_tournament_id ON tournament.stage USING btree (tournament_id);
ALTER TABLE tournament.stage ADD CONSTRAINT uq_stage_id_tournament UNIQUE (id, tournament_id);

CREATE TABLE tournament.stage_item (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    stage_id bigint NOT NULL,
    name character varying NOT NULL,
    type tournament.stageitemtype NOT NULL,
    "order" integer NOT NULL,
    CONSTRAINT stage_item_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_tournament_stage_item_stage_id ON tournament.stage_item USING btree (stage_id);
ALTER TABLE tournament.stage_item ADD CONSTRAINT uq_stage_item_id_stage UNIQUE (id, stage_id);

CREATE TABLE tournament.stage_item_input (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    stage_item_id bigint NOT NULL,
    slot integer NOT NULL,
    input_type tournament.stageiteminputtype NOT NULL,
    team_id bigint,
    source_result_id bigint,
    seat_source character varying(8) DEFAULT 'flow'::character varying NOT NULL,
    CONSTRAINT ck_stage_item_input_seat_source CHECK ((seat_source IN ('flow', 'manual'))),
    CONSTRAINT stage_item_input_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_tournament_stage_item_input_stage_item_id ON tournament.stage_item_input USING btree (stage_item_id);
CREATE INDEX ix_tournament_stage_item_input_team_id ON tournament.stage_item_input USING btree (team_id);
ALTER TABLE tournament.stage_item_input ADD CONSTRAINT uq_stage_item_input_item_slot UNIQUE (stage_item_id, slot);
CREATE INDEX ix_tournament_stage_item_input_source_result_id ON tournament.stage_item_input USING btree (source_result_id);

CREATE TABLE tournament.stage_round_best_of (
    stage_id bigint NOT NULL,
    round integer NOT NULL,
    best_of integer NOT NULL,
    CONSTRAINT ck_stage_round_best_of_best_of CHECK ((best_of >= 1)),
    CONSTRAINT stage_round_best_of_pkey PRIMARY KEY (stage_id, round)
);

CREATE TABLE tournament.stage_round_schedule (
    stage_id integer NOT NULL,
    round integer NOT NULL,
    starts_at timestamp with time zone NOT NULL,
    CONSTRAINT stage_round_schedule_pkey PRIMARY KEY (stage_id, round)
);

CREATE TABLE tournament.standing (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id integer NOT NULL,
    team_id integer NOT NULL,
    stage_id integer,
    stage_item_id integer,
    "position" integer NOT NULL,
    overall_position integer DEFAULT 0 NOT NULL,
    matches integer NOT NULL,
    win integer NOT NULL,
    draw integer NOT NULL,
    lose integer NOT NULL,
    points double precision NOT NULL,
    buchholz double precision,
    tb integer,
    score_differential integer,
    full_buchholz double precision,
    tie_group integer,
    is_pinned boolean DEFAULT false NOT NULL,
    swiss_status character varying(16),
    progressive_rounds json,
    CONSTRAINT ck_standing_swiss_status CHECK ((swiss_status IN ('qualified', 'eliminated'))),
    CONSTRAINT standing_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_standing_stage_stage_item_team ON tournament.standing USING btree (stage_id, stage_item_id, team_id);
CREATE INDEX ix_standing_tournament_position ON tournament.standing USING btree (tournament_id, overall_position);
CREATE INDEX ix_tournament_standing_stage_id ON tournament.standing USING btree (stage_id);
CREATE INDEX ix_tournament_standing_stage_item_id ON tournament.standing USING btree (stage_item_id);
CREATE INDEX ix_tournament_standing_team_id ON tournament.standing USING btree (team_id);
CREATE INDEX ix_tournament_standing_tournament_id ON tournament.standing USING btree (tournament_id);
CREATE UNIQUE INDEX uq_standing_tournament_stage_item_team ON tournament.standing USING btree (tournament_id, stage_id, COALESCE(stage_item_id, 0), team_id);

CREATE TABLE tournament.standing_pin (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    stage_id bigint NOT NULL,
    stage_item_id bigint,
    team_id bigint NOT NULL,
    "position" integer NOT NULL,
    CONSTRAINT ck_standing_pin_position CHECK (("position" >= 1)),
    CONSTRAINT standing_pin_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_tournament_standing_pin_tournament_id ON tournament.standing_pin USING btree (tournament_id);
CREATE INDEX ix_tournament_standing_pin_team_id ON tournament.standing_pin USING btree (team_id);
CREATE UNIQUE INDEX uq_standing_pin_team ON tournament.standing_pin USING btree (stage_id, stage_item_id, team_id) NULLS NOT DISTINCT;
CREATE UNIQUE INDEX uq_standing_pin_position ON tournament.standing_pin USING btree (stage_id, stage_item_id, "position") NULLS NOT DISTINCT;

CREATE TABLE tournament.swiss_bye (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    stage_id bigint NOT NULL,
    stage_item_id bigint,
    team_id bigint NOT NULL,
    round integer,
    CONSTRAINT swiss_bye_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_tournament_swiss_bye_stage_id ON tournament.swiss_bye USING btree (stage_id);
CREATE INDEX ix_tournament_swiss_bye_team_id ON tournament.swiss_bye USING btree (team_id);

CREATE TABLE tournament.swiss_stopped_scope (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    stage_id bigint NOT NULL,
    stage_item_id bigint,
    CONSTRAINT swiss_stopped_scope_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX uq_swiss_stopped_scope ON tournament.swiss_stopped_scope USING btree (stage_id, stage_item_id) NULLS NOT DISTINCT;

CREATE TABLE tournament.team (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    balancer_name character varying NOT NULL,
    name character varying NOT NULL,
    captain_id bigint,
    tournament_id bigint NOT NULL,
    image_url character varying,
    formation_node_id bigint,
    CONSTRAINT team_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_tournament_team_captain_id ON tournament.team USING btree (captain_id);
CREATE INDEX ix_tournament_team_tournament_id ON tournament.team USING btree (tournament_id);
ALTER TABLE tournament.team ADD CONSTRAINT uq_team_id_tournament UNIQUE (id, tournament_id);
CREATE INDEX ix_team_formation_node_id ON tournament.team USING btree (formation_node_id);

CREATE TABLE tournament.tournament (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    workspace_id bigint NOT NULL,
    name character varying NOT NULL,
    description character varying,
    is_finished boolean DEFAULT false NOT NULL,
    is_hidden boolean DEFAULT false NOT NULL,
    status tournament.tournamentstatus NOT NULL,
    start_date timestamp with time zone,
    end_date timestamp with time zone,
    auto_transitions_enabled boolean DEFAULT true NOT NULL,
    division_grid_version_id bigint,
    slug character varying NOT NULL,
    cover_image_url character varying,
    logo_url character varying,
    rules text,
    discord_broadcasts_enabled boolean DEFAULT true NOT NULL,
    discord_dms_enabled boolean DEFAULT true NOT NULL,
    discipline character varying(32) DEFAULT 'overwatch'::character varying NOT NULL,
    logs_official boolean DEFAULT false NOT NULL,
    pov_stream_delay_s integer DEFAULT 0 NOT NULL,
    prize_pool jsonb,
    CONSTRAINT ck_tournament_pov_stream_delay_s CHECK (((pov_stream_delay_s >= 0) AND (pov_stream_delay_s <= 900))),
    CONSTRAINT tournament_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_tournament_tournament_division_grid_version_id ON tournament.tournament USING btree (division_grid_version_id);
CREATE INDEX ix_tournament_tournament_is_hidden ON tournament.tournament USING btree (is_hidden);
CREATE INDEX ix_tournament_tournament_workspace_id ON tournament.tournament USING btree (workspace_id);
CREATE UNIQUE INDEX ix_tournament_tournament_slug ON tournament.tournament USING btree (slug);
ALTER TABLE tournament.tournament ADD CONSTRAINT uq_tournament_owner_key UNIQUE (id, workspace_id, discipline);
CREATE INDEX ix_tournament_tournament_status ON tournament.tournament USING btree (status);

CREATE TABLE tournament.tournament_link (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    kind character varying(32) NOT NULL,
    label character varying(128),
    url character varying(500) NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    CONSTRAINT tournament_link_pkey PRIMARY KEY (id),
    CONSTRAINT uq_tournament_link_tournament_kind_url UNIQUE (tournament_id, kind, url)
);
CREATE INDEX ix_tournament_link_tournament_active ON tournament.tournament_link USING btree (tournament_id, is_active);
CREATE INDEX ix_tournament_tournament_link_tournament_id ON tournament.tournament_link USING btree (tournament_id);

CREATE TABLE tournament.tournament_preview_access (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    auth_user_id bigint NOT NULL,
    CONSTRAINT tournament_preview_access_pkey PRIMARY KEY (id),
    CONSTRAINT uq_tournament_preview_access_tournament_user UNIQUE (tournament_id, auth_user_id)
);
CREATE INDEX ix_tournament_tournament_preview_access_auth_user_id ON tournament.tournament_preview_access USING btree (auth_user_id);
CREATE INDEX ix_tournament_tournament_preview_access_tournament_id ON tournament.tournament_preview_access USING btree (tournament_id);

CREATE TABLE tournament.tournament_sponsor (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    name character varying(100) NOT NULL,
    label character varying(100),
    url text,
    logo_url character varying,
    sort_order integer DEFAULT 0 NOT NULL,
    CONSTRAINT tournament_sponsor_pkey PRIMARY KEY (id)
);
CREATE INDEX ix_tournament_tournament_sponsor_tournament_id ON tournament.tournament_sponsor USING btree (tournament_id);

CREATE TABLE tournament.voice_channel (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    stage_id bigint,
    team_id bigint,
    kind character varying(16) NOT NULL,
    slot_key character varying(64) NOT NULL,
    discord_channel_id bigint,
    owned boolean DEFAULT true NOT NULL,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    delete_requested_at timestamp with time zone,
    CONSTRAINT ck_voice_channel_kind CHECK ((kind IN ('category', 'hub', 'team', 'swiss_slot'))),
    CONSTRAINT ck_voice_channel_status CHECK ((status IN ('pending', 'active', 'deleting'))),
    CONSTRAINT voice_channel_pkey PRIMARY KEY (id),
    CONSTRAINT uq_voice_channel_slot UNIQUE (tournament_id, slot_key),
    CONSTRAINT voice_channel_discord_channel_id_key UNIQUE (discord_channel_id)
);

CREATE TABLE tournament.voice_settings (
    id bigserial NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone,
    tournament_id bigint NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    private boolean DEFAULT false NOT NULL,
    early_teams boolean DEFAULT false NOT NULL,
    category_id bigint,
    staff_role_ids bigint[] DEFAULT '{}'::bigint[] NOT NULL,
    last_synced_at timestamp with time zone,
    sync_issues jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT voice_settings_pkey PRIMARY KEY (id),
    CONSTRAINT voice_settings_tournament_id_key UNIQUE (tournament_id)
);

CREATE TRIGGER stat_def_slot BEFORE INSERT OR DELETE OR UPDATE ON stats.stat_def FOR EACH ROW EXECUTE FUNCTION stats.stat_def_slot();

CREATE VIEW stats.fact_rows AS
 SELECT l.match_id,
    (0)::smallint AS segment,
    l.encounter_team_id,
    l.workspace_member_id,
    l.entity_id,
    'character'::character varying(16) AS entity_kind,
    d.id AS stat_id,
    l."values"[d.slot] AS value,
    d.discipline,
    d.code
   FROM ((stats.match_line l
     JOIN stats.match m ON ((m.id = l.match_id)))
     JOIN stats.stat_def d ON (((d.discipline)::text = (m.discipline)::text)))
  WHERE (l."values"[d.slot] IS NOT NULL)
UNION ALL
 SELECT l.match_id,
    l.segment,
    l.encounter_team_id,
    l.workspace_member_id,
    l.entity_id,
    'character'::character varying(16) AS entity_kind,
    d.id AS stat_id,
    l."values"[d.slot] AS value,
    d.discipline,
    d.code
   FROM ((stats.round_line l
     JOIN stats.match m ON ((m.id = l.match_id)))
     JOIN stats.stat_def d ON (((d.discipline)::text = (m.discipline)::text)))
  WHERE (l."values"[d.slot] IS NOT NULL)
UNION ALL
 SELECT l.match_id,
    (0)::smallint AS segment,
    l.encounter_team_id,
    NULL::bigint AS workspace_member_id,
    NULL::bigint AS entity_id,
    'character'::character varying(16) AS entity_kind,
    d.id AS stat_id,
    l."values"[d.slot] AS value,
    d.discipline,
    d.code
   FROM ((stats.match_team l
     JOIN stats.match m ON ((m.id = l.match_id)))
     JOIN stats.stat_def d ON (((d.discipline)::text = (m.discipline)::text)))
  WHERE (l."values"[d.slot] IS NOT NULL);

CREATE MATERIALIZED VIEW stats.mv_entity_global_stats AS
 WITH played AS (
         SELECT l.match_id,
            l.workspace_member_id,
            l.entity_id,
            l."values",
            m.discipline,
            m.duration_s
           FROM ((((stats.match_line l
             JOIN stats.match m ON ((m.id = l.match_id)))
             JOIN encounter.encounter qe ON (((qe.id = m.encounter_id) AND (qe.tournament_id IS NOT NULL))))
             JOIN catalog.entity ce ON (((ce.id = l.entity_id) AND ((ce.kind)::text = 'character'::text) AND ((ce.discipline)::text = (m.discipline)::text))))
             JOIN stats.stat_def h ON ((((h.discipline)::text = (m.discipline)::text) AND ((h.code)::text = 'hero_time_played'::text))))
          WHERE ((l.workspace_member_id IS NOT NULL) AND (l."values"[h.slot] > (60)::double precision))
        ), eligible AS (
         SELECT p.match_id,
            p.workspace_member_id,
            p.entity_id,
            d.id AS stat_id,
            p."values"[d.slot] AS value,
            p.discipline,
            d.code,
            p.duration_s
           FROM (played p
             JOIN stats.stat_def d ON (((d.discipline)::text = (p.discipline)::text)))
          WHERE (p."values"[d.slot] IS NOT NULL)
        ), agg AS (
         SELECT e.entity_id,
            e.stat_id,
            sum(e.value ORDER BY e.match_id, e.workspace_member_id) AS sum_value,
            sum(e.duration_s ORDER BY e.match_id, e.workspace_member_id) AS sum_time
           FROM eligible e
          GROUP BY e.entity_id, e.stat_id
        ), ranked AS (
         SELECT e.match_id,
            e.workspace_member_id,
            e.entity_id,
            e.stat_id,
            e.value,
            e.discipline,
            e.code,
            e.duration_s,
            row_number() OVER (PARTITION BY e.entity_id, e.stat_id ORDER BY (e.value * (
                CASE
                    WHEN (e.code IN ('deaths', 'damage_taken', 'environmental_deaths', 'shots_missed', 'damage_fb', 'performance')) THEN '-1.0'::numeric
                    ELSE 1.0
                END)::double precision) DESC, e.match_id DESC, e.workspace_member_id) AS rn
           FROM eligible e
        ), best AS (
         SELECT r.discipline,
            r.entity_id,
            r.stat_id,
            r.value AS best_value,
            m.encounter_id,
            mp.name AS map_name,
            mp.image_path AS map_image_path,
            t.name AS tournament_name,
            u.name AS username
           FROM ((((((ranked r
             JOIN stats.match m ON ((m.id = r.match_id)))
             JOIN catalog.entity mp ON (((mp.id = m.map_entity_id) AND ((mp.kind)::text = 'map'::text) AND ((mp.discipline)::text = (m.discipline)::text))))
             JOIN encounter.encounter enc ON (((enc.id = m.encounter_id) AND (enc.workspace_id = m.workspace_id) AND ((enc.discipline)::text = (m.discipline)::text))))
             JOIN tournament.tournament t ON ((t.id = enc.tournament_id)))
             JOIN public.workspace_member wm ON (((wm.id = r.workspace_member_id) AND (wm.workspace_id = m.workspace_id))))
             JOIN players."user" u ON ((u.id = wm.player_id)))
          WHERE (r.rn = 1)
        )
 SELECT b.discipline,
    a.stat_id,
    a.entity_id,
    b.best_value,
    ((a.sum_value / NULLIF(a.sum_time, (0)::double precision)) * (600)::double precision) AS avg,
    jsonb_build_object('encounter_id', b.encounter_id, 'map_name', b.map_name, 'map_image_path', b.map_image_path, 'tournament_name', b.tournament_name, 'username', b.username) AS metadata
   FROM (agg a
     JOIN best b ON (((b.entity_id = a.entity_id) AND (b.stat_id = a.stat_id))));
CREATE UNIQUE INDEX uq_mv_entity_global_stats ON stats.mv_entity_global_stats USING btree (discipline, stat_id, entity_id);
"""

# In the order the old chain made them, not by name: Postgres fires a deleted row's foreign keys in that order, so a
# cascade can remove the rows that a later NO ACTION key would complain about.
FOREIGN_KEYS = r"""
ALTER TABLE public.division_grid ADD CONSTRAINT division_grid_source_grid_id_fkey FOREIGN KEY (source_grid_id) REFERENCES public.division_grid(id) ON DELETE SET NULL;
ALTER TABLE public.division_grid_version ADD CONSTRAINT division_grid_version_created_from_version_id_fkey FOREIGN KEY (created_from_version_id) REFERENCES public.division_grid_version(id) ON DELETE SET NULL;
ALTER TABLE public.division_grid_version ADD CONSTRAINT division_grid_version_grid_id_fkey FOREIGN KEY (grid_id) REFERENCES public.division_grid(id) ON DELETE CASCADE;
ALTER TABLE public.division_grid ADD CONSTRAINT division_grid_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE public.division_grid ADD CONSTRAINT fk_division_grid_source_workspace FOREIGN KEY (source_workspace_id) REFERENCES public.workspace(id) ON DELETE SET NULL;
ALTER TABLE achievements.rule ADD CONSTRAINT rule_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE auth.api_key ADD CONSTRAINT api_key_auth_user_id_fkey FOREIGN KEY (auth_user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE auth.api_key ADD CONSTRAINT api_key_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE auth.oauth_connections ADD CONSTRAINT oauth_connections_auth_user_id_fkey FOREIGN KEY (auth_user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE auth.refresh_token ADD CONSTRAINT refresh_token_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE auth.roles ADD CONSTRAINT roles_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE auth.user_permission_deny ADD CONSTRAINT user_permission_deny_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE auth.user_permission_deny ADD CONSTRAINT user_permission_deny_permission_id_fkey FOREIGN KEY (permission_id) REFERENCES auth.permissions(id) ON DELETE CASCADE;
ALTER TABLE auth.user_permission_deny ADD CONSTRAINT user_permission_deny_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE auth.user_permission_deny ADD CONSTRAINT user_permission_deny_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE registration.status ADD CONSTRAINT registration_status_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE balancer.workspace_config ADD CONSTRAINT workspace_config_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE balancer.workspace_config ADD CONSTRAINT workspace_config_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE public.division_grid_import_job ADD CONSTRAINT division_grid_import_job_requested_by_user_id_fkey FOREIGN KEY (requested_by_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE public.division_grid_import_job ADD CONSTRAINT division_grid_import_job_source_workspace_id_fkey FOREIGN KEY (source_workspace_id) REFERENCES public.workspace(id) ON DELETE SET NULL;
ALTER TABLE public.division_grid_import_job ADD CONSTRAINT division_grid_import_job_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE public.division_grid_mapping ADD CONSTRAINT division_grid_mapping_source_version_id_fkey FOREIGN KEY (source_version_id) REFERENCES public.division_grid_version(id) ON DELETE CASCADE;
ALTER TABLE public.division_grid_mapping ADD CONSTRAINT division_grid_mapping_target_version_id_fkey FOREIGN KEY (target_version_id) REFERENCES public.division_grid_version(id) ON DELETE CASCADE;
ALTER TABLE public.division_grid_tier ADD CONSTRAINT division_grid_tier_version_id_fkey FOREIGN KEY (version_id) REFERENCES public.division_grid_version(id) ON DELETE CASCADE;
ALTER TABLE players."user" ADD CONSTRAINT user_auth_user_id_fkey FOREIGN KEY (auth_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE public.settings ADD CONSTRAINT settings_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE subscriptions.check_log ADD CONSTRAINT check_log_auth_user_id_fkey FOREIGN KEY (auth_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE subscriptions.check_log ADD CONSTRAINT check_log_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE SET NULL;
ALTER TABLE subscriptions.entitlement ADD CONSTRAINT entitlement_auth_user_id_fkey FOREIGN KEY (auth_user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE subscriptions.entitlement ADD CONSTRAINT entitlement_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE subscriptions.provider_config ADD CONSTRAINT provider_config_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE subscriptions.requirement ADD CONSTRAINT requirement_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE tournament.encounter_saved_view ADD CONSTRAINT encounter_saved_view_auth_user_id_fkey FOREIGN KEY (auth_user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE tournament.encounter_saved_view ADD CONSTRAINT encounter_saved_view_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE tournament.tournament ADD CONSTRAINT tournament_division_grid_version_id_fkey FOREIGN KEY (division_grid_version_id) REFERENCES public.division_grid_version(id) ON DELETE SET NULL;
ALTER TABLE tournament.tournament ADD CONSTRAINT tournament_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE achievements.evaluation_run ADD CONSTRAINT evaluation_run_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE SET NULL;
ALTER TABLE achievements.evaluation_run ADD CONSTRAINT evaluation_run_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE analytics.job ADD CONSTRAINT job_requested_by_user_id_fkey FOREIGN KEY (requested_by_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE analytics.job ADD CONSTRAINT job_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE analytics.job ADD CONSTRAINT job_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE analytics.ml_model_artifact ADD CONSTRAINT ml_model_artifact_algorithm_id_fkey FOREIGN KEY (algorithm_id) REFERENCES analytics.algorithms(id) ON DELETE CASCADE;
ALTER TABLE analytics.ml_model_artifact ADD CONSTRAINT ml_model_artifact_training_cutoff_tournament_id_fkey FOREIGN KEY (training_cutoff_tournament_id) REFERENCES tournament.tournament(id) ON DELETE SET NULL;
ALTER TABLE auth.role_permissions ADD CONSTRAINT role_permissions_permission_id_fkey FOREIGN KEY (permission_id) REFERENCES auth.permissions(id) ON DELETE CASCADE;
ALTER TABLE auth.role_permissions ADD CONSTRAINT role_permissions_role_id_fkey FOREIGN KEY (role_id) REFERENCES auth.roles(id) ON DELETE CASCADE;
ALTER TABLE auth.user_roles ADD CONSTRAINT user_roles_role_id_fkey FOREIGN KEY (role_id) REFERENCES auth.roles(id) ON DELETE CASCADE;
ALTER TABLE auth.user_roles ADD CONSTRAINT user_roles_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE balancer.balance ADD CONSTRAINT balance_saved_by_fkey FOREIGN KEY (saved_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE balancer.balance ADD CONSTRAINT balance_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE balancer.balance ADD CONSTRAINT balance_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE SET NULL;
ALTER TABLE registration.form ADD CONSTRAINT registration_form_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE registration.form ADD CONSTRAINT registration_form_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE registration.google_sheet_feed ADD CONSTRAINT registration_google_sheet_feed_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE balancer.tournament_config ADD CONSTRAINT tournament_config_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE balancer.tournament_config ADD CONSTRAINT tournament_config_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE balancer.tournament_config ADD CONSTRAINT tournament_config_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE public.division_grid_mapping_rule ADD CONSTRAINT division_grid_mapping_rule_mapping_id_fkey FOREIGN KEY (mapping_id) REFERENCES public.division_grid_mapping(id) ON DELETE CASCADE;
ALTER TABLE public.division_grid_mapping_rule ADD CONSTRAINT division_grid_mapping_rule_source_tier_id_fkey FOREIGN KEY (source_tier_id) REFERENCES public.division_grid_tier(id) ON DELETE CASCADE;
ALTER TABLE public.division_grid_mapping_rule ADD CONSTRAINT division_grid_mapping_rule_target_tier_id_fkey FOREIGN KEY (target_tier_id) REFERENCES public.division_grid_tier(id) ON DELETE CASCADE;
ALTER TABLE stats.discord_channel ADD CONSTRAINT discord_channel_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE players.social_account ADD CONSTRAINT social_account_user_id_fkey FOREIGN KEY (user_id) REFERENCES players."user"(id) ON DELETE CASCADE;
ALTER TABLE players.user_merge_audit ADD CONSTRAINT user_merge_audit_operator_auth_user_id_fkey FOREIGN KEY (operator_auth_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE players.user_merge_audit ADD CONSTRAINT user_merge_audit_source_user_id_fkey FOREIGN KEY (source_user_id) REFERENCES players."user"(id) ON DELETE SET NULL;
ALTER TABLE players.user_merge_audit ADD CONSTRAINT user_merge_audit_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES players."user"(id) ON DELETE SET NULL;
ALTER TABLE tournament.encounter_report_form ADD CONSTRAINT encounter_report_form_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.recalculation_state ADD CONSTRAINT recalculation_state_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.stage ADD CONSTRAINT stage_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.team ADD CONSTRAINT team_captain_id_fkey FOREIGN KEY (captain_id) REFERENCES players."user"(id) ON DELETE SET NULL;
ALTER TABLE tournament.team ADD CONSTRAINT team_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.tournament_preview_access ADD CONSTRAINT tournament_preview_access_auth_user_id_fkey FOREIGN KEY (auth_user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE tournament.tournament_preview_access ADD CONSTRAINT tournament_preview_access_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE public.workspace_member ADD CONSTRAINT workspace_member_player_id_fkey FOREIGN KEY (player_id) REFERENCES players."user"(id) ON DELETE CASCADE;
ALTER TABLE public.workspace_member ADD CONSTRAINT workspace_member_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE analytics.standings_distribution ADD CONSTRAINT standings_distribution_algorithm_id_fkey FOREIGN KEY (algorithm_id) REFERENCES analytics.algorithms(id) ON DELETE CASCADE;
ALTER TABLE analytics.standings_distribution ADD CONSTRAINT standings_distribution_team_id_fkey FOREIGN KEY (team_id) REFERENCES tournament.team(id) ON DELETE CASCADE;
ALTER TABLE analytics.standings_distribution ADD CONSTRAINT standings_distribution_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE balancer.balance_variant ADD CONSTRAINT balance_variant_balance_id_fkey FOREIGN KEY (balance_id) REFERENCES balancer.balance(id) ON DELETE CASCADE;
ALTER TABLE draft.session ADD CONSTRAINT draft_session_source_balance_id_fkey FOREIGN KEY (source_balance_id) REFERENCES balancer.balance(id) ON DELETE SET NULL;
ALTER TABLE draft.session ADD CONSTRAINT draft_session_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE registration.registration ADD CONSTRAINT registration_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE registration.registration ADD CONSTRAINT registration_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE registration.registration ADD CONSTRAINT registration_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) ON DELETE SET NULL;
ALTER TABLE rank.fetch_log ADD CONSTRAINT fetch_log_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES players.social_account(id) ON DELETE SET NULL;
ALTER TABLE rank.rank_snapshot ADD CONSTRAINT rank_snapshot_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES players.social_account(id) ON DELETE CASCADE;
ALTER TABLE rank.rank_snapshot ADD CONSTRAINT rank_snapshot_user_id_fkey FOREIGN KEY (user_id) REFERENCES players."user"(id) ON DELETE CASCADE;
ALTER TABLE players.social_account_visibility ADD CONSTRAINT social_account_visibility_account_id_fkey FOREIGN KEY (account_id) REFERENCES players.social_account(id) ON DELETE CASCADE;
ALTER TABLE players.social_account_visibility ADD CONSTRAINT social_account_visibility_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE tournament.pick_ban_config ADD CONSTRAINT pick_ban_config_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE CASCADE;
ALTER TABLE tournament.pick_ban_config ADD CONSTRAINT pick_ban_config_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.player ADD CONSTRAINT player_related_player_id_fkey FOREIGN KEY (related_player_id) REFERENCES tournament.player(id) ON DELETE SET NULL;
ALTER TABLE tournament.player ADD CONSTRAINT player_team_id_fkey FOREIGN KEY (team_id) REFERENCES tournament.team(id) ON DELETE CASCADE;
ALTER TABLE tournament.player ADD CONSTRAINT player_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.player ADD CONSTRAINT player_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) ON DELETE CASCADE;
ALTER TABLE tournament.stage_item ADD CONSTRAINT stage_item_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE CASCADE;
ALTER TABLE analytics.anomaly_feedback ADD CONSTRAINT anomaly_feedback_player_id_fkey FOREIGN KEY (player_id) REFERENCES tournament.player(id) ON DELETE CASCADE;
ALTER TABLE analytics.anomaly_feedback ADD CONSTRAINT anomaly_feedback_reviewer_user_id_fkey FOREIGN KEY (reviewer_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE analytics.anomaly_feedback ADD CONSTRAINT anomaly_feedback_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE analytics.performance ADD CONSTRAINT performance_algorithm_id_fkey FOREIGN KEY (algorithm_id) REFERENCES analytics.algorithms(id) ON DELETE CASCADE;
ALTER TABLE analytics.performance ADD CONSTRAINT performance_player_id_fkey FOREIGN KEY (player_id) REFERENCES tournament.player(id) ON DELETE CASCADE;
ALTER TABLE analytics.performance ADD CONSTRAINT performance_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE analytics.shifts ADD CONSTRAINT shifts_algorithm_id_fkey FOREIGN KEY (algorithm_id) REFERENCES analytics.algorithms(id) ON DELETE CASCADE;
ALTER TABLE analytics.shifts ADD CONSTRAINT shifts_player_id_fkey FOREIGN KEY (player_id) REFERENCES tournament.player(id) ON DELETE CASCADE;
ALTER TABLE analytics.shifts ADD CONSTRAINT shifts_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE analytics.player_shift ADD CONSTRAINT tournament_player_id_fkey FOREIGN KEY (player_id) REFERENCES tournament.player(id) ON DELETE CASCADE;
ALTER TABLE analytics.player_shift ADD CONSTRAINT tournament_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE draft.audit_event ADD CONSTRAINT draft_audit_event_actor_auth_user_id_fkey FOREIGN KEY (actor_auth_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE draft.audit_event ADD CONSTRAINT draft_audit_event_session_id_fkey FOREIGN KEY (session_id) REFERENCES draft.session(id) ON DELETE CASCADE;
ALTER TABLE draft.team ADD CONSTRAINT draft_team_captain_auth_user_id_fkey FOREIGN KEY (captain_auth_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE draft.team ADD CONSTRAINT draft_team_captain_workspace_member_id_fkey FOREIGN KEY (captain_workspace_member_id) REFERENCES public.workspace_member(id) ON DELETE SET NULL;
ALTER TABLE draft.team ADD CONSTRAINT draft_team_exported_team_id_fkey FOREIGN KEY (exported_team_id) REFERENCES tournament.team(id) ON DELETE SET NULL;
ALTER TABLE draft.team ADD CONSTRAINT draft_team_session_id_fkey FOREIGN KEY (session_id) REFERENCES draft.session(id) ON DELETE CASCADE;
ALTER TABLE registration.google_sheet_binding ADD CONSTRAINT registration_google_sheet_binding_feed_id_fkey FOREIGN KEY (feed_id) REFERENCES registration.google_sheet_feed(id) ON DELETE CASCADE;
ALTER TABLE registration.google_sheet_binding ADD CONSTRAINT registration_google_sheet_binding_registration_id_fkey FOREIGN KEY (registration_id) REFERENCES registration.registration(id) ON DELETE CASCADE;
ALTER TABLE registration.role ADD CONSTRAINT registration_role_registration_id_fkey FOREIGN KEY (registration_id) REFERENCES registration.registration(id) ON DELETE CASCADE;
ALTER TABLE balancer.team ADD CONSTRAINT team_balance_id_fkey FOREIGN KEY (balance_id) REFERENCES balancer.balance(id) ON DELETE CASCADE;
ALTER TABLE balancer.team ADD CONSTRAINT team_exported_team_id_fkey FOREIGN KEY (exported_team_id) REFERENCES tournament.team(id) ON DELETE SET NULL;
ALTER TABLE balancer.team ADD CONSTRAINT team_variant_id_fkey FOREIGN KEY (variant_id) REFERENCES balancer.balance_variant(id) ON DELETE CASCADE;
ALTER TABLE rank.account_state ADD CONSTRAINT battle_tag_state_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES players.social_account(id) ON DELETE CASCADE;
ALTER TABLE tournament.challonge_source ADD CONSTRAINT challonge_source_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE SET NULL;
ALTER TABLE tournament.challonge_source ADD CONSTRAINT challonge_source_stage_item_id_fkey FOREIGN KEY (stage_item_id) REFERENCES tournament.stage_item(id) ON DELETE SET NULL;
ALTER TABLE tournament.challonge_source ADD CONSTRAINT challonge_source_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.computation_job ADD CONSTRAINT computation_job_requested_by_user_id_fkey FOREIGN KEY (requested_by_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE tournament.computation_job ADD CONSTRAINT computation_job_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE CASCADE;
ALTER TABLE tournament.computation_job ADD CONSTRAINT computation_job_stage_item_id_fkey FOREIGN KEY (stage_item_id) REFERENCES tournament.stage_item(id) ON DELETE CASCADE;
ALTER TABLE tournament.computation_job ADD CONSTRAINT computation_job_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.pick_ban_config_item ADD CONSTRAINT pick_ban_config_item_pick_ban_config_id_fkey FOREIGN KEY (pick_ban_config_id) REFERENCES tournament.pick_ban_config(id) ON DELETE CASCADE;
ALTER TABLE tournament.pick_ban_config_slot ADD CONSTRAINT pick_ban_config_slot_pick_ban_config_id_fkey FOREIGN KEY (pick_ban_config_id) REFERENCES tournament.pick_ban_config(id) ON DELETE CASCADE;
ALTER TABLE tournament.stage_item_input ADD CONSTRAINT stage_item_input_stage_item_id_fkey FOREIGN KEY (stage_item_id) REFERENCES tournament.stage_item(id) ON DELETE CASCADE;
ALTER TABLE tournament.stage_item_input ADD CONSTRAINT stage_item_input_team_id_fkey FOREIGN KEY (team_id) REFERENCES tournament.team(id) ON DELETE SET NULL;
ALTER TABLE tournament.standing ADD CONSTRAINT standing_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE SET NULL;
ALTER TABLE tournament.standing ADD CONSTRAINT standing_stage_item_id_fkey FOREIGN KEY (stage_item_id) REFERENCES tournament.stage_item(id) ON DELETE SET NULL;
ALTER TABLE tournament.standing ADD CONSTRAINT standing_team_id_fkey FOREIGN KEY (team_id) REFERENCES tournament.team(id) ON DELETE CASCADE;
ALTER TABLE tournament.standing ADD CONSTRAINT standing_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE analytics.match_quality ADD CONSTRAINT match_quality_algorithm_id_fkey FOREIGN KEY (algorithm_id) REFERENCES analytics.algorithms(id) ON DELETE CASCADE;
ALTER TABLE analytics.match_quality ADD CONSTRAINT match_quality_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE analytics.player_anomaly ADD CONSTRAINT player_anomaly_player_id_fkey FOREIGN KEY (player_id) REFERENCES tournament.player(id) ON DELETE CASCADE;
ALTER TABLE analytics.player_anomaly ADD CONSTRAINT player_anomaly_source_encounter_id_fkey FOREIGN KEY (source_encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE analytics.player_anomaly ADD CONSTRAINT player_anomaly_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE draft.player ADD CONSTRAINT draft_player_drafted_by_team_id_fkey FOREIGN KEY (drafted_by_team_id) REFERENCES draft.team(id) ON DELETE SET NULL;
ALTER TABLE draft.player ADD CONSTRAINT draft_player_session_id_fkey FOREIGN KEY (session_id) REFERENCES draft.session(id) ON DELETE CASCADE;
ALTER TABLE registration.role_entity ADD CONSTRAINT registration_role_entity_role_id_fkey FOREIGN KEY (role_id) REFERENCES registration.role(id) ON DELETE CASCADE;
ALTER TABLE balancer.team_slot ADD CONSTRAINT team_slot_team_id_fkey FOREIGN KEY (team_id) REFERENCES balancer.team(id) ON DELETE CASCADE;
ALTER TABLE tournament.challonge_match_mapping ADD CONSTRAINT challonge_match_mapping_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE tournament.challonge_match_mapping ADD CONSTRAINT challonge_match_mapping_source_id_fkey FOREIGN KEY (source_id) REFERENCES tournament.challonge_source(id) ON DELETE CASCADE;
ALTER TABLE tournament.challonge_participant_mapping ADD CONSTRAINT challonge_participant_mapping_source_id_fkey FOREIGN KEY (source_id) REFERENCES tournament.challonge_source(id) ON DELETE CASCADE;
ALTER TABLE tournament.challonge_participant_mapping ADD CONSTRAINT challonge_participant_mapping_team_id_fkey FOREIGN KEY (team_id) REFERENCES tournament.team(id) ON DELETE CASCADE;
ALTER TABLE tournament.challonge_sync_log ADD CONSTRAINT challonge_sync_log_source_id_fkey FOREIGN KEY (source_id) REFERENCES tournament.challonge_source(id) ON DELETE SET NULL;
ALTER TABLE tournament.challonge_sync_log ADD CONSTRAINT challonge_sync_log_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE encounter.result_audit ADD CONSTRAINT encounter_result_audit_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES players."user"(id) ON DELETE SET NULL;
ALTER TABLE encounter.result_audit ADD CONSTRAINT encounter_result_audit_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE tournament.pick_ban_config_slot_item ADD CONSTRAINT pick_ban_config_slot_item_pick_ban_config_slot_id_fkey FOREIGN KEY (pick_ban_config_slot_id) REFERENCES tournament.pick_ban_config_slot(id) ON DELETE CASCADE;
ALTER TABLE encounter.pick_ban_session ADD CONSTRAINT pick_ban_session_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE tournament.scrim_room ADD CONSTRAINT scrim_room_created_by_auth_user_id_fkey FOREIGN KEY (created_by_auth_user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE tournament.scrim_room ADD CONSTRAINT scrim_room_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE tournament.scrim_room ADD CONSTRAINT scrim_room_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE CASCADE;
ALTER TABLE tournament.scrim_room ADD CONSTRAINT scrim_room_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.scrim_room ADD CONSTRAINT scrim_room_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE draft.pick ADD CONSTRAINT draft_pick_draft_team_id_fkey FOREIGN KEY (draft_team_id) REFERENCES draft.team(id) ON DELETE CASCADE;
ALTER TABLE draft.pick ADD CONSTRAINT draft_pick_picked_by_workspace_member_id_fkey FOREIGN KEY (picked_by_workspace_member_id) REFERENCES public.workspace_member(id) ON DELETE SET NULL;
ALTER TABLE draft.pick ADD CONSTRAINT draft_pick_picked_player_id_fkey FOREIGN KEY (picked_player_id) REFERENCES draft.player(id) ON DELETE SET NULL;
ALTER TABLE draft.pick ADD CONSTRAINT draft_pick_session_id_fkey FOREIGN KEY (session_id) REFERENCES draft.session(id) ON DELETE CASCADE;
ALTER TABLE achievements.evaluation_result ADD CONSTRAINT evaluation_result_achievement_rule_id_fkey FOREIGN KEY (achievement_rule_id) REFERENCES achievements.rule(id) ON DELETE CASCADE;
ALTER TABLE achievements.evaluation_result ADD CONSTRAINT evaluation_result_run_id_fkey FOREIGN KEY (run_id) REFERENCES achievements.evaluation_run(id) ON DELETE SET NULL;
ALTER TABLE achievements.evaluation_result ADD CONSTRAINT evaluation_result_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE achievements.evaluation_result ADD CONSTRAINT evaluation_result_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) ON DELETE CASCADE;
ALTER TABLE achievements.override ADD CONSTRAINT override_achievement_rule_id_fkey FOREIGN KEY (achievement_rule_id) REFERENCES achievements.rule(id) ON DELETE CASCADE;
ALTER TABLE achievements.override ADD CONSTRAINT override_granted_by_fkey FOREIGN KEY (granted_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE achievements.override ADD CONSTRAINT override_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE achievements.override ADD CONSTRAINT override_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) ON DELETE CASCADE;
ALTER TABLE draft.session ADD CONSTRAINT fk_draft_session_current_pick FOREIGN KEY (current_pick_id) REFERENCES draft.pick(id) ON DELETE SET NULL;
ALTER TABLE tournament.tournament_link ADD CONSTRAINT tournament_link_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE players.favorite_player ADD CONSTRAINT favorite_player_auth_user_id_fkey FOREIGN KEY (auth_user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE players.favorite_player ADD CONSTRAINT favorite_player_player_id_fkey FOREIGN KEY (player_id) REFERENCES players."user"(id) ON DELETE CASCADE;
ALTER TABLE registration.team ADD CONSTRAINT registration_team_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE registration.team ADD CONSTRAINT registration_team_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE registration.team ADD CONSTRAINT registration_team_exported_team_id_fkey FOREIGN KEY (exported_team_id) REFERENCES tournament.team(id) ON DELETE SET NULL;
ALTER TABLE registration.team ADD CONSTRAINT registration_team_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE registration.team_invite ADD CONSTRAINT registration_team_invite_team_id_fkey FOREIGN KEY (team_id) REFERENCES registration.team(id) ON DELETE CASCADE;
ALTER TABLE registration.team_invite ADD CONSTRAINT registration_team_invite_target_auth_user_id_fkey FOREIGN KEY (target_auth_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE registration.team_invite ADD CONSTRAINT registration_team_invite_invited_by_fkey FOREIGN KEY (invited_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE registration.team_invite ADD CONSTRAINT registration_team_invite_accepted_registration_id_fkey FOREIGN KEY (accepted_registration_id) REFERENCES registration.registration(id) ON DELETE SET NULL;
ALTER TABLE registration.registration ADD CONSTRAINT fk_registration_registration_team FOREIGN KEY (registration_team_id) REFERENCES registration.team(id) ON DELETE SET NULL;
ALTER TABLE registration.team ADD CONSTRAINT fk_registration_team_captain_registration FOREIGN KEY (captain_registration_id) REFERENCES registration.registration(id) ON DELETE SET NULL;
ALTER TABLE tournament.slug_redirect ADD CONSTRAINT slug_redirect_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE mix.custom_game ADD CONSTRAINT custom_game_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE mix.custom_game ADD CONSTRAINT custom_game_host_user_id_fkey FOREIGN KEY (host_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE mix.player ADD CONSTRAINT custom_game_player_custom_game_id_fkey FOREIGN KEY (custom_game_id) REFERENCES mix.custom_game(id) ON DELETE CASCADE;
ALTER TABLE balancer.member_rank ADD CONSTRAINT member_rank_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE balancer.member_rank ADD CONSTRAINT member_rank_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) ON DELETE CASCADE;
ALTER TABLE balancer.member_rank ADD CONSTRAINT member_rank_author_user_id_fkey FOREIGN KEY (author_user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE mix.player ADD CONSTRAINT fk_custom_game_player_workspace_member_id FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) ON DELETE CASCADE;
ALTER TABLE public.workspace ADD CONSTRAINT fk_workspace_discord_guild_verified_by_auth_user_id FOREIGN KEY (discord_guild_verified_by_auth_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE public.workspace ADD CONSTRAINT fk_workspace_owner_id FOREIGN KEY (owner_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE mix.co_host ADD CONSTRAINT custom_game_co_host_custom_game_id_fkey FOREIGN KEY (custom_game_id) REFERENCES mix.custom_game(id) ON DELETE CASCADE;
ALTER TABLE mix.co_host ADD CONSTRAINT custom_game_co_host_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE mix.player_role ADD CONSTRAINT custom_game_player_role_custom_game_player_id_fkey FOREIGN KEY (custom_game_player_id) REFERENCES mix.player(id) ON DELETE CASCADE;
ALTER TABLE mix.team_name ADD CONSTRAINT custom_game_team_name_custom_game_id_fkey FOREIGN KEY (custom_game_id) REFERENCES mix.custom_game(id) ON DELETE CASCADE;
ALTER TABLE auth.api_key_scope ADD CONSTRAINT api_key_scope_api_key_id_fkey FOREIGN KEY (api_key_id) REFERENCES auth.api_key(id) ON DELETE CASCADE;
ALTER TABLE balancer.user_config ADD CONSTRAINT user_config_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE quota.plan_limit ADD CONSTRAINT plan_limit_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES quota.plan(id) ON DELETE CASCADE;
ALTER TABLE quota.workspace_limit ADD CONSTRAINT workspace_limit_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE quota.workspace_limit ADD CONSTRAINT workspace_limit_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE quota.api_key_limit ADD CONSTRAINT api_key_limit_api_key_id_fkey FOREIGN KEY (api_key_id) REFERENCES auth.api_key(id) ON DELETE CASCADE;
ALTER TABLE quota.api_key_limit ADD CONSTRAINT api_key_limit_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE public.workspace ADD CONSTRAINT fk_workspace_quota_plan_id FOREIGN KEY (quota_plan_id) REFERENCES quota.plan(id) ON DELETE SET NULL;
ALTER TABLE registration.form_version ADD CONSTRAINT registration_form_version_form_id_fkey FOREIGN KEY (form_id) REFERENCES registration.form(id) ON DELETE CASCADE;
ALTER TABLE registration.form_version ADD CONSTRAINT registration_form_version_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE registration.form_template ADD CONSTRAINT registration_form_template_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE registration.form_template ADD CONSTRAINT registration_form_template_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE registration.identity ADD CONSTRAINT registration_identity_registration_id_fkey FOREIGN KEY (registration_id) REFERENCES registration.registration(id) ON DELETE CASCADE;
ALTER TABLE registration.form ADD CONSTRAINT fk_registration_form_current_version_id FOREIGN KEY (current_version_id) REFERENCES registration.form_version(id) ON DELETE SET NULL;
ALTER TABLE registration.registration ADD CONSTRAINT fk_registration_form_version_id FOREIGN KEY (form_version_id) REFERENCES registration.form_version(id) ON DELETE SET NULL;
ALTER TABLE encounter.game ADD CONSTRAINT encounter_game_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE public.notification_preference ADD CONSTRAINT notification_preference_auth_user_id_fkey FOREIGN KEY (auth_user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE public.notification_workspace_config ADD CONSTRAINT notification_workspace_config_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE tournament.standing_pin ADD CONSTRAINT standing_pin_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.standing_pin ADD CONSTRAINT standing_pin_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE CASCADE;
ALTER TABLE tournament.standing_pin ADD CONSTRAINT standing_pin_stage_item_id_fkey FOREIGN KEY (stage_item_id) REFERENCES tournament.stage_item(id) ON DELETE CASCADE;
ALTER TABLE tournament.standing_pin ADD CONSTRAINT standing_pin_team_id_fkey FOREIGN KEY (team_id) REFERENCES tournament.team(id) ON DELETE CASCADE;
ALTER TABLE tournament.stage_round_best_of ADD CONSTRAINT stage_round_best_of_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE CASCADE;
ALTER TABLE tournament.swiss_bye ADD CONSTRAINT swiss_bye_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE CASCADE;
ALTER TABLE tournament.swiss_bye ADD CONSTRAINT swiss_bye_stage_item_id_fkey FOREIGN KEY (stage_item_id) REFERENCES tournament.stage_item(id) ON DELETE CASCADE;
ALTER TABLE tournament.swiss_bye ADD CONSTRAINT swiss_bye_team_id_fkey FOREIGN KEY (team_id) REFERENCES tournament.team(id) ON DELETE CASCADE;
ALTER TABLE tournament.swiss_stopped_scope ADD CONSTRAINT swiss_stopped_scope_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE CASCADE;
ALTER TABLE tournament.swiss_stopped_scope ADD CONSTRAINT swiss_stopped_scope_stage_item_id_fkey FOREIGN KEY (stage_item_id) REFERENCES tournament.stage_item(id) ON DELETE CASCADE;
ALTER TABLE mix.lobby ADD CONSTRAINT custom_game_lobby_custom_game_id_fkey FOREIGN KEY (custom_game_id) REFERENCES mix.custom_game(id) ON DELETE CASCADE;
ALTER TABLE encounter.room_event ADD CONSTRAINT encounter_room_event_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE encounter.room_event ADD CONSTRAINT encounter_room_event_actor_auth_user_id_fkey FOREIGN KEY (actor_auth_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE balancer.member_hidden_rating ADD CONSTRAINT member_hidden_rating_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE balancer.member_hidden_rating ADD CONSTRAINT member_hidden_rating_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) ON DELETE CASCADE;
ALTER TABLE tournament.tournament ADD CONSTRAINT tournament_discipline_fkey FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE encounter.scoring_rule ADD CONSTRAINT scoring_rule_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE tournament.stage ADD CONSTRAINT stage_scoring_rule_id_fkey FOREIGN KEY (scoring_rule_id) REFERENCES encounter.scoring_rule(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.team ADD CONSTRAINT team_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE encounter.team_member ADD CONSTRAINT team_member_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE encounter.team_member ADD CONSTRAINT fk_team_member_team FOREIGN KEY (encounter_team_id, encounter_id, active) REFERENCES encounter.team(id, encounter_id, active) ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.team_member ADD CONSTRAINT fk_team_member_workspace_member FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.game_team ADD CONSTRAINT game_team_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE encounter.game_team ADD CONSTRAINT fk_game_team_game FOREIGN KEY (game_id, encounter_id) REFERENCES encounter.game(id, encounter_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.game_team ADD CONSTRAINT fk_game_team_team FOREIGN KEY (encounter_team_id, encounter_id) REFERENCES encounter.team(id, encounter_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.game_claim ADD CONSTRAINT game_claim_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE encounter.game_claim ADD CONSTRAINT game_claim_reporter_user_id_fkey FOREIGN KEY (reporter_user_id) REFERENCES players."user"(id) ON DELETE SET NULL;
ALTER TABLE encounter.game_claim ADD CONSTRAINT fk_game_claim_game FOREIGN KEY (game_id, encounter_id) REFERENCES encounter.game(id, encounter_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.game_claim ADD CONSTRAINT fk_game_claim_claimant FOREIGN KEY (game_id, claimant_team_id) REFERENCES encounter.game_team(game_id, encounter_team_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.game_claim_result ADD CONSTRAINT fk_claim_result_claim FOREIGN KEY (claim_id, game_id) REFERENCES encounter.game_claim(id, game_id) ON DELETE CASCADE;
ALTER TABLE encounter.game_claim_result ADD CONSTRAINT fk_claim_result_participant FOREIGN KEY (game_id, encounter_team_id) REFERENCES encounter.game_team(game_id, encounter_team_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.team_report ADD CONSTRAINT team_report_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE encounter.team_report ADD CONSTRAINT team_report_reporter_user_id_fkey FOREIGN KEY (reporter_user_id) REFERENCES players."user"(id) ON DELETE SET NULL;
ALTER TABLE encounter.team_report ADD CONSTRAINT fk_team_report_team FOREIGN KEY (encounter_team_id, encounter_id) REFERENCES encounter.team(id, encounter_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.team_report_result ADD CONSTRAINT fk_report_result_report FOREIGN KEY (report_id, encounter_id) REFERENCES encounter.team_report(id, encounter_id) ON DELETE CASCADE;
ALTER TABLE encounter.team_report_result ADD CONSTRAINT fk_report_result_team FOREIGN KEY (encounter_team_id, encounter_id) REFERENCES encounter.team(id, encounter_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.readiness ADD CONSTRAINT readiness_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE encounter.readiness ADD CONSTRAINT readiness_ready_user_id_fkey FOREIGN KEY (ready_user_id) REFERENCES players."user"(id) ON DELETE SET NULL;
ALTER TABLE encounter.readiness ADD CONSTRAINT fk_readiness_team FOREIGN KEY (encounter_team_id, encounter_id) REFERENCES encounter.team(id, encounter_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.encounter ADD CONSTRAINT fk_encounter_owner FOREIGN KEY (tournament_id, workspace_id, discipline) REFERENCES tournament.tournament(id, workspace_id, discipline) ON DELETE CASCADE;
ALTER TABLE encounter.encounter ADD CONSTRAINT fk_encounter_scoring_rule FOREIGN KEY (scoring_rule_id, workspace_id) REFERENCES encounter.scoring_rule(id, workspace_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.result_audit ADD CONSTRAINT fk_result_audit_game FOREIGN KEY (game_id, encounter_id) REFERENCES encounter.game(id, encounter_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.result_audit ADD CONSTRAINT fk_result_audit_adopted FOREIGN KEY (adopted_team_id, encounter_id) REFERENCES encounter.team(id, encounter_id) ON DELETE SET NULL (adopted_team_id);
ALTER TABLE encounter.room_event ADD CONSTRAINT fk_room_event_team FOREIGN KEY (encounter_team_id, encounter_id) REFERENCES encounter.team(id, encounter_id) ON DELETE SET NULL (encounter_team_id);
ALTER TABLE encounter.pick_ban_session ADD CONSTRAINT fk_pick_ban_session_first_team FOREIGN KEY (first_team_id, encounter_id) REFERENCES encounter.team(id, encounter_id) ON DELETE SET NULL (first_team_id);
ALTER TABLE encounter.pick_ban_session ADD CONSTRAINT fk_pick_ban_session_pending_chooser FOREIGN KEY (pending_chooser_team_id, encounter_id) REFERENCES encounter.team(id, encounter_id) ON DELETE SET NULL (pending_chooser_team_id);
ALTER TABLE encounter.pick_ban_session ADD CONSTRAINT fk_pick_ban_session_undo_requested_by FOREIGN KEY (undo_requested_by_team_id, encounter_id) REFERENCES encounter.team(id, encounter_id) ON DELETE SET NULL (undo_requested_by_team_id);
ALTER TABLE encounter.pick_ban_entry ADD CONSTRAINT fk_pick_ban_entry_session FOREIGN KEY (session_id, encounter_id) REFERENCES encounter.pick_ban_session(id, encounter_id) ON DELETE CASCADE;
ALTER TABLE encounter.pick_ban_submission ADD CONSTRAINT fk_pick_ban_submission_session FOREIGN KEY (session_id, encounter_id) REFERENCES encounter.pick_ban_session(id, encounter_id) ON DELETE CASCADE;
ALTER TABLE encounter.pick_ban_submission ADD CONSTRAINT fk_pick_ban_submission_team FOREIGN KEY (encounter_team_id, encounter_id) REFERENCES encounter.team(id, encounter_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE mix.custom_game ADD CONSTRAINT fk_custom_game_discipline FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE mix.custom_game ADD CONSTRAINT fk_custom_game_scoring_rule FOREIGN KEY (scoring_rule_id, workspace_id) REFERENCES encounter.scoring_rule(id, workspace_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.encounter ADD CONSTRAINT fk_encounter_custom_game FOREIGN KEY (custom_game_id, workspace_id, discipline) REFERENCES mix.custom_game(id, workspace_id, discipline) ON DELETE CASCADE;
ALTER TABLE mix.round ADD CONSTRAINT fk_custom_game_round_encounter FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE mix.round_member ADD CONSTRAINT fk_custom_game_round_member_round FOREIGN KEY (encounter_id) REFERENCES mix.round(encounter_id) ON DELETE CASCADE;
ALTER TABLE mix.round_member ADD CONSTRAINT fk_custom_game_round_member_workspace_member FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE catalog.entity ADD CONSTRAINT fk_entity_discipline FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE catalog.entity ADD CONSTRAINT fk_entity_parent FOREIGN KEY (parent_id, discipline) REFERENCES catalog.entity(id, discipline);
ALTER TABLE catalog.alias_miss ADD CONSTRAINT fk_alias_miss_discipline FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE encounter.game ADD CONSTRAINT fk_game_map FOREIGN KEY (map_id, map_kind) REFERENCES catalog.entity(id, kind) ON DELETE RESTRICT;
ALTER TABLE registration.role_entity ADD CONSTRAINT fk_registration_role_entity_entity FOREIGN KEY (entity_id, entity_kind) REFERENCES catalog.entity(id, kind) ON DELETE CASCADE;
ALTER TABLE achievements.rule ADD CONSTRAINT fk_rule_discipline FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE achievements.rule ADD CONSTRAINT fk_rule_entity FOREIGN KEY (entity_id, entity_kind, discipline) REFERENCES catalog.entity(id, kind, discipline) ON DELETE SET NULL (entity_id);
ALTER TABLE catalog.role_dimension ADD CONSTRAINT fk_role_dimension_discipline FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE catalog.role ADD CONSTRAINT fk_role_dimension FOREIGN KEY (dimension_id) REFERENCES catalog.role_dimension(id);
ALTER TABLE catalog.role ADD CONSTRAINT fk_role_workspace FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE catalog.role ADD CONSTRAINT fk_role_parent FOREIGN KEY (parent_role_id, dimension_id) REFERENCES catalog.role(id, dimension_id);
ALTER TABLE roster.team_format ADD CONSTRAINT fk_team_format_workspace FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE roster.team_format ADD CONSTRAINT fk_team_format_discipline FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE roster.team_format ADD CONSTRAINT fk_team_format_tournament FOREIGN KEY (tournament_id, workspace_id, discipline) REFERENCES tournament.tournament(id, workspace_id, discipline) ON DELETE CASCADE;
ALTER TABLE roster.team_format ADD CONSTRAINT fk_team_format_custom_game FOREIGN KEY (custom_game_id, workspace_id, discipline) REFERENCES mix.custom_game(id, workspace_id, discipline) ON DELETE CASCADE;
ALTER TABLE roster.team_format_dimension ADD CONSTRAINT fk_tfd_format FOREIGN KEY (team_format_id, discipline) REFERENCES roster.team_format(id, discipline) ON DELETE CASCADE;
ALTER TABLE roster.team_format_dimension ADD CONSTRAINT fk_tfd_dimension FOREIGN KEY (dimension_id, discipline) REFERENCES catalog.role_dimension(id, discipline);
ALTER TABLE roster.format_role_rule ADD CONSTRAINT fk_frr_dimension FOREIGN KEY (team_format_id, dimension_id) REFERENCES roster.team_format_dimension(team_format_id, dimension_id) ON DELETE CASCADE;
ALTER TABLE roster.format_role_rule ADD CONSTRAINT fk_frr_role FOREIGN KEY (role_id, dimension_id) REFERENCES catalog.role(id, dimension_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE tournament.player_role ADD CONSTRAINT fk_player_role_player FOREIGN KEY (player_id) REFERENCES tournament.player(id) ON DELETE CASCADE;
ALTER TABLE tournament.player_role ADD CONSTRAINT fk_player_role_role FOREIGN KEY (role_id, dimension_id) REFERENCES catalog.role(id, dimension_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE registration.role ADD CONSTRAINT fk_registration_role_role FOREIGN KEY (role_id, dimension_id) REFERENCES catalog.role(id, dimension_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.team_member_role ADD CONSTRAINT fk_team_member_role_member FOREIGN KEY (team_member_id) REFERENCES encounter.team_member(id) ON DELETE CASCADE;
ALTER TABLE encounter.team_member_role ADD CONSTRAINT fk_team_member_role_role FOREIGN KEY (role_id, dimension_id) REFERENCES catalog.role(id, dimension_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE mix.player_role ADD CONSTRAINT fk_custom_game_player_role_role FOREIGN KEY (role_id, dimension_id) REFERENCES catalog.role(id, dimension_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE draft.player ADD CONSTRAINT fk_draft_player_captain_role FOREIGN KEY (captain_role_id, dimension_id) REFERENCES catalog.role(id, dimension_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE draft.pick ADD CONSTRAINT fk_draft_pick_target_role FOREIGN KEY (target_role_id, dimension_id) REFERENCES catalog.role(id, dimension_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE balancer.team_slot ADD CONSTRAINT fk_team_slot_role FOREIGN KEY (role_id, dimension_id) REFERENCES catalog.role(id, dimension_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE analytics.ml_model_artifact ADD CONSTRAINT fk_ml_model_artifact_role FOREIGN KEY (role_id, dimension_id) REFERENCES catalog.role(id, dimension_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE balancer.member_rank ADD CONSTRAINT fk_member_rank_role FOREIGN KEY (role_id, dimension_id) REFERENCES catalog.role(id, dimension_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE balancer.member_hidden_rating ADD CONSTRAINT fk_member_hidden_rating_role FOREIGN KEY (role_id, dimension_id) REFERENCES catalog.role(id, dimension_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE public.division_grid ADD CONSTRAINT fk_division_grid_discipline FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE public.workspace_division_grid_default ADD CONSTRAINT workspace_division_grid_default_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE public.workspace_division_grid_default ADD CONSTRAINT workspace_division_grid_default_discipline_fkey FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE public.workspace_division_grid_default ADD CONSTRAINT workspace_division_grid_default_version_id_fkey FOREIGN KEY (version_id) REFERENCES public.division_grid_version(id) ON DELETE CASCADE;
ALTER TABLE stats.stat_def ADD CONSTRAINT stat_def_discipline_fkey FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE stats.event_type ADD CONSTRAINT event_type_discipline_fkey FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE stats.ingest_job ADD CONSTRAINT ingest_job_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.ingest_job ADD CONSTRAINT ingest_job_discipline_fkey FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE stats.ingest_job ADD CONSTRAINT ingest_job_uploader_user_id_fkey FOREIGN KEY (uploader_user_id) REFERENCES players."user"(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.ingest_job ADD CONSTRAINT ingest_job_api_key_id_fkey FOREIGN KEY (api_key_id) REFERENCES auth.api_key(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.ingest_job ADD CONSTRAINT ingest_job_hint_tournament_id_fkey FOREIGN KEY (hint_tournament_id) REFERENCES tournament.tournament(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.ingest_job ADD CONSTRAINT ingest_job_hint_encounter_id_fkey FOREIGN KEY (hint_encounter_id) REFERENCES encounter.encounter(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.ingest_job ADD CONSTRAINT ingest_job_hint_encounter_game_id_fkey FOREIGN KEY (hint_encounter_game_id) REFERENCES encounter.game(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.match ADD CONSTRAINT match_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.match ADD CONSTRAINT fk_stats_match_encounter FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.match ADD CONSTRAINT fk_stats_match_game FOREIGN KEY (encounter_game_id) REFERENCES encounter.game(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.match ADD CONSTRAINT match_ingest_job_id_fkey FOREIGN KEY (ingest_job_id) REFERENCES stats.ingest_job(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.match ADD CONSTRAINT fk_match_map FOREIGN KEY (map_entity_id, discipline, map_kind) REFERENCES catalog.entity(id, discipline, kind) ON DELETE RESTRICT;
ALTER TABLE stats.match_team ADD CONSTRAINT fk_match_team_match FOREIGN KEY (match_id, encounter_id) REFERENCES stats.match(id, encounter_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.match_team ADD CONSTRAINT fk_match_team_encounter_team FOREIGN KEY (encounter_team_id, encounter_id) REFERENCES encounter.team(id, encounter_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.match_player ADD CONSTRAINT match_player_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.match_player ADD CONSTRAINT match_player_observed_role_id_fkey FOREIGN KEY (observed_role_id) REFERENCES catalog.role(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.match_player ADD CONSTRAINT fk_match_player_team FOREIGN KEY (match_id, encounter_team_id) REFERENCES stats.match_team(match_id, encounter_team_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.segment ADD CONSTRAINT segment_match_id_fkey FOREIGN KEY (match_id) REFERENCES stats.match(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.stat_baseline ADD CONSTRAINT stat_baseline_role_id_fkey FOREIGN KEY (role_id) REFERENCES catalog.role(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.stat_baseline ADD CONSTRAINT stat_baseline_stat_id_fkey FOREIGN KEY (stat_id) REFERENCES stats.stat_def(id);
ALTER TABLE stats.event ADD CONSTRAINT fk_event_match FOREIGN KEY (match_id) REFERENCES stats.match(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.event ADD CONSTRAINT fk_event_type FOREIGN KEY (type_id) REFERENCES stats.event_type(id);
ALTER TABLE stats.event ADD CONSTRAINT fk_event_actor FOREIGN KEY (match_id, actor_member_id) REFERENCES stats.match_player(match_id, workspace_member_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.event ADD CONSTRAINT fk_event_target FOREIGN KEY (match_id, target_member_id) REFERENCES stats.match_player(match_id, workspace_member_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.event ADD CONSTRAINT fk_event_actor_team FOREIGN KEY (match_id, actor_team_id) REFERENCES stats.match_team(match_id, encounter_team_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.event ADD CONSTRAINT fk_event_target_team FOREIGN KEY (match_id, target_team_id) REFERENCES stats.match_team(match_id, encounter_team_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.event ADD CONSTRAINT fk_event_entity FOREIGN KEY (entity_id, entity_kind) REFERENCES catalog.entity(id, kind) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.event ADD CONSTRAINT fk_event_related_entity FOREIGN KEY (related_entity_id, entity_kind) REFERENCES catalog.entity(id, kind) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE achievements.evaluation_result ADD CONSTRAINT evaluation_result_match_id_fkey FOREIGN KEY (match_id) REFERENCES stats.match(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE achievements.override ADD CONSTRAINT override_match_id_fkey FOREIGN KEY (match_id) REFERENCES stats.match(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE catalog.alias_miss ADD CONSTRAINT fk_alias_miss_ingest_job FOREIGN KEY (last_ingest_job_id) REFERENCES stats.ingest_job(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE registration.form_template ADD CONSTRAINT fk_registration_form_template_discipline FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE achievements.evaluation_result ADD CONSTRAINT fk_eval_result_encounter_id FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE draft.player ADD CONSTRAINT fk_draft_player_registration FOREIGN KEY (registration_id) REFERENCES registration.registration(id) ON DELETE RESTRICT;
ALTER TABLE mix.lobby ADD CONSTRAINT fk_custom_game_lobby_next_map FOREIGN KEY (next_map_id, next_map_kind) REFERENCES catalog.entity(id, kind) ON DELETE SET NULL (next_map_id);
ALTER TABLE registration.team ADD CONSTRAINT fk_registration_team_invite_cap_reset_by FOREIGN KEY (invite_cap_reset_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE registration.team ADD CONSTRAINT fk_registration_team_roster_locked_by FOREIGN KEY (roster_locked_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE registration.team ADD CONSTRAINT fk_registration_team_subscription_covered_by FOREIGN KEY (subscription_covered_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE registration.team_invite ADD CONSTRAINT fk_registration_team_invite_revoked_by FOREIGN KEY (revoked_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE stats.match_fetch ADD CONSTRAINT fk_match_fetch_workspace FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE stats.match_fetch ADD CONSTRAINT fk_match_fetch_discipline FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE stats.match_fetch ADD CONSTRAINT fk_match_fetch_tournament FOREIGN KEY (hint_tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE stats.match_fetch ADD CONSTRAINT fk_match_fetch_encounter FOREIGN KEY (hint_encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE stats.match_fetch ADD CONSTRAINT fk_match_fetch_game FOREIGN KEY (hint_encounter_game_id) REFERENCES encounter.game(id) ON DELETE CASCADE;
ALTER TABLE stats.match_fetch ADD CONSTRAINT fk_match_fetch_requested_by FOREIGN KEY (requested_by_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE stats.match_fetch ADD CONSTRAINT fk_match_fetch_ingest_job FOREIGN KEY (ingest_job_id) REFERENCES stats.ingest_job(id) ON DELETE SET NULL;
ALTER TABLE stats.match ADD CONSTRAINT fk_match_mode FOREIGN KEY (mode_entity_id, discipline, mode_kind) REFERENCES catalog.entity(id, discipline, kind) ON DELETE RESTRICT;
ALTER TABLE encounter.game ADD CONSTRAINT fk_game_mode FOREIGN KEY (mode_id, mode_kind) REFERENCES catalog.entity(id, kind) ON DELETE RESTRICT;
ALTER TABLE mix.lobby ADD CONSTRAINT fk_custom_game_lobby_live_encounter FOREIGN KEY (live_encounter_id) REFERENCES encounter.encounter(id) ON DELETE SET NULL;
ALTER TABLE draft.session ADD CONSTRAINT fk_draft_session_tournament FOREIGN KEY (tournament_id, workspace_id, discipline) REFERENCES tournament.tournament(id, workspace_id, discipline) ON DELETE CASCADE;
ALTER TABLE draft.session ADD CONSTRAINT fk_draft_session_custom_game FOREIGN KEY (custom_game_id, workspace_id, discipline) REFERENCES mix.custom_game(id, workspace_id, discipline) ON DELETE CASCADE;
ALTER TABLE draft.session ADD CONSTRAINT fk_draft_session_lobby FOREIGN KEY (custom_game_id, lobby_index) REFERENCES mix.lobby(custom_game_id, lobby_index) ON DELETE CASCADE;
ALTER TABLE draft.player ADD CONSTRAINT fk_draft_player_workspace_member FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.pick_ban_submission ADD CONSTRAINT fk_pick_ban_submission_team_member FOREIGN KEY (team_member_id) REFERENCES encounter.team_member(id) ON DELETE CASCADE;
ALTER TABLE encounter.pick_ban_entry ADD CONSTRAINT fk_pick_ban_entry_picked_for FOREIGN KEY (picked_for_member_id) REFERENCES encounter.team_member(id) ON DELETE SET NULL;
ALTER TABLE stream.session ADD CONSTRAINT session_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE stream.session ADD CONSTRAINT session_user_id_fkey FOREIGN KEY (user_id) REFERENCES players."user"(id) ON DELETE CASCADE;
ALTER TABLE encounter.pick_ban_entry ADD CONSTRAINT fk_pick_ban_entry_picked_by FOREIGN KEY (picked_by_team_id, encounter_id) REFERENCES encounter.team(id, encounter_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE encounter.pick_ban_entry ADD CONSTRAINT fk_pick_ban_entry_protected_by FOREIGN KEY (protected_by_team_id, encounter_id) REFERENCES encounter.team(id, encounter_id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.stat_baseline ADD CONSTRAINT fk_stat_baseline_entity FOREIGN KEY (entity_id) REFERENCES catalog.entity(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.match_search ADD CONSTRAINT fk_match_search_workspace FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE stats.match_search ADD CONSTRAINT fk_match_search_discipline FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE stats.match_search ADD CONSTRAINT fk_match_search_encounter FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE tournament.player_standing ADD CONSTRAINT player_standing_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.player_standing ADD CONSTRAINT player_standing_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE CASCADE;
ALTER TABLE tournament.player_standing ADD CONSTRAINT player_standing_registration_id_fkey FOREIGN KEY (registration_id) REFERENCES registration.registration(id) ON DELETE SET NULL;
ALTER TABLE tournament.player_standing ADD CONSTRAINT player_standing_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) ON DELETE CASCADE;
ALTER TABLE tournament.player_standing_pin ADD CONSTRAINT player_standing_pin_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE CASCADE;
ALTER TABLE tournament.player_standing_pin ADD CONSTRAINT player_standing_pin_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) ON DELETE CASCADE;
ALTER TABLE tournament.voice_settings ADD CONSTRAINT voice_settings_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.voice_channel ADD CONSTRAINT voice_channel_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.voice_channel ADD CONSTRAINT voice_channel_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE SET NULL;
ALTER TABLE tournament.voice_channel ADD CONSTRAINT voice_channel_team_id_fkey FOREIGN KEY (team_id) REFERENCES tournament.team(id) ON DELETE SET NULL;
ALTER TABLE mix.bot_lobby ADD CONSTRAINT bot_lobby_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE mix.bot_lobby ADD CONSTRAINT bot_lobby_custom_game_id_fkey FOREIGN KEY (custom_game_id) REFERENCES mix.custom_game(id) ON DELETE CASCADE;
ALTER TABLE mix.bot_lobby ADD CONSTRAINT fk_custom_game_bot_lobby_encounter FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE mix.bot_lobby ADD CONSTRAINT fk_custom_game_bot_lobby_discipline FOREIGN KEY (discipline) REFERENCES catalog.discipline(code);
ALTER TABLE mix.bot_lobby ADD CONSTRAINT bot_lobby_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE tournament.participant_result ADD CONSTRAINT participant_result_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.participant_result ADD CONSTRAINT participant_result_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) ON DELETE CASCADE;
ALTER TABLE tournament.participant_result ADD CONSTRAINT participant_result_final_team_id_fkey FOREIGN KEY (final_team_id) REFERENCES tournament.team(id) ON DELETE SET NULL;
ALTER TABLE tournament.flow_node ADD CONSTRAINT flow_node_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.flow_node ADD CONSTRAINT flow_node_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE CASCADE;
ALTER TABLE tournament.flow_edge ADD CONSTRAINT flow_edge_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.flow_edge ADD CONSTRAINT flow_edge_source_node_id_fkey FOREIGN KEY (source_node_id) REFERENCES tournament.flow_node(id) ON DELETE CASCADE;
ALTER TABLE tournament.flow_edge ADD CONSTRAINT flow_edge_target_node_id_fkey FOREIGN KEY (target_node_id) REFERENCES tournament.flow_node(id) ON DELETE CASCADE;
ALTER TABLE tournament.flow_node_result ADD CONSTRAINT flow_node_result_node_id_fkey FOREIGN KEY (node_id) REFERENCES tournament.flow_node(id) ON DELETE CASCADE;
ALTER TABLE tournament.flow_node_result ADD CONSTRAINT flow_node_result_workspace_member_id_fkey FOREIGN KEY (workspace_member_id) REFERENCES public.workspace_member(id) ON DELETE CASCADE;
ALTER TABLE tournament.flow_node_result ADD CONSTRAINT flow_node_result_team_id_fkey FOREIGN KEY (team_id) REFERENCES tournament.team(id) ON DELETE CASCADE;
ALTER TABLE tournament.flow_node_result ADD CONSTRAINT flow_node_result_stage_item_id_fkey FOREIGN KEY (stage_item_id) REFERENCES tournament.stage_item(id) ON DELETE CASCADE;
ALTER TABLE tournament.flow_node_schedule ADD CONSTRAINT flow_node_schedule_node_id_fkey FOREIGN KEY (node_id) REFERENCES tournament.flow_node(id) ON DELETE CASCADE;
ALTER TABLE tournament.participant_result ADD CONSTRAINT participant_result_source_node_id_fkey FOREIGN KEY (source_node_id) REFERENCES tournament.flow_node(id) ON DELETE SET NULL;
ALTER TABLE balancer.balance ADD CONSTRAINT fk_balance_formation_node_id FOREIGN KEY (formation_node_id) REFERENCES tournament.flow_node(id) ON DELETE CASCADE;
ALTER TABLE balancer.tournament_config ADD CONSTRAINT fk_tournament_config_formation_node_id FOREIGN KEY (formation_node_id) REFERENCES tournament.flow_node(id) ON DELETE CASCADE;
ALTER TABLE draft.session ADD CONSTRAINT fk_session_formation_node_id FOREIGN KEY (formation_node_id) REFERENCES tournament.flow_node(id) ON DELETE CASCADE;
ALTER TABLE tournament.team ADD CONSTRAINT team_formation_node_id_fkey FOREIGN KEY (formation_node_id) REFERENCES tournament.flow_node(id) ON DELETE RESTRICT;
ALTER TABLE tournament.player ADD CONSTRAINT player_formation_node_id_fkey FOREIGN KEY (formation_node_id) REFERENCES tournament.flow_node(id) ON DELETE RESTRICT;
ALTER TABLE registration.registration_entry ADD CONSTRAINT registration_entry_registration_node_id_fkey FOREIGN KEY (registration_node_id) REFERENCES tournament.flow_node(id) ON DELETE RESTRICT;
ALTER TABLE registration.registration_entry ADD CONSTRAINT registration_entry_registration_id_fkey FOREIGN KEY (registration_id) REFERENCES registration.registration(id) ON DELETE CASCADE;
ALTER TABLE registration.registration_entry ADD CONSTRAINT registration_entry_checked_in_by_fkey FOREIGN KEY (checked_in_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE registration.registration_entry ADD CONSTRAINT registration_entry_reviewed_by_fkey FOREIGN KEY (reviewed_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE registration.registration_entry ADD CONSTRAINT registration_entry_deleted_by_fkey FOREIGN KEY (deleted_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE registration.google_sheet_feed ADD CONSTRAINT google_sheet_feed_registration_node_id_fkey FOREIGN KEY (registration_node_id) REFERENCES tournament.flow_node(id) ON DELETE RESTRICT;
ALTER TABLE registration.team ADD CONSTRAINT team_registration_node_id_fkey FOREIGN KEY (registration_node_id) REFERENCES tournament.flow_node(id) ON DELETE RESTRICT;
ALTER TABLE tournament.stage_item_input ADD CONSTRAINT stage_item_input_source_result_id_fkey FOREIGN KEY (source_result_id) REFERENCES tournament.flow_node_result(id) ON DELETE SET NULL;
ALTER TABLE encounter.team ADD CONSTRAINT fk_team_encounter_tournament FOREIGN KEY (encounter_id, tournament_id) REFERENCES encounter.encounter(id, tournament_id) ON DELETE CASCADE DEFERRABLE;
ALTER TABLE encounter.team ADD CONSTRAINT fk_team_source FOREIGN KEY (team_id, tournament_id) REFERENCES tournament.team(id, tournament_id) ON DELETE SET NULL (team_id) DEFERRABLE;
ALTER TABLE tournament.bracket_encounter ADD CONSTRAINT fk_bracket_encounter FOREIGN KEY (encounter_id, tournament_id) REFERENCES encounter.encounter(id, tournament_id) ON DELETE CASCADE DEFERRABLE;
ALTER TABLE tournament.bracket_encounter ADD CONSTRAINT fk_bracket_stage FOREIGN KEY (stage_id, tournament_id) REFERENCES tournament.stage(id, tournament_id) ON DELETE SET NULL (stage_id) DEFERRABLE;
ALTER TABLE tournament.encounter_link ADD CONSTRAINT fk_link_source FOREIGN KEY (source_encounter_id, tournament_id) REFERENCES encounter.encounter(id, tournament_id) ON DELETE CASCADE DEFERRABLE;
ALTER TABLE tournament.encounter_link ADD CONSTRAINT fk_link_target FOREIGN KEY (target_encounter_id, tournament_id) REFERENCES encounter.encounter(id, tournament_id) ON DELETE CASCADE DEFERRABLE;
ALTER TABLE registration.note ADD CONSTRAINT note_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE registration.note ADD CONSTRAINT note_registration_id_fkey FOREIGN KEY (registration_id) REFERENCES registration.registration(id) ON DELETE CASCADE;
ALTER TABLE registration.note ADD CONSTRAINT note_registration_team_id_fkey FOREIGN KEY (registration_team_id) REFERENCES registration.team(id) ON DELETE CASCADE;
ALTER TABLE registration.note ADD CONSTRAINT note_author_id_fkey FOREIGN KEY (author_id) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE registration.note_attachment ADD CONSTRAINT note_attachment_note_id_fkey FOREIGN KEY (note_id) REFERENCES registration.note(id) ON DELETE CASCADE;
ALTER TABLE registration.note_attachment ADD CONSTRAINT note_attachment_uploaded_by_fkey FOREIGN KEY (uploaded_by) REFERENCES auth."user"(id) ON DELETE SET NULL;
ALTER TABLE rank.account_profile ADD CONSTRAINT account_profile_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES players.social_account(id) ON DELETE CASCADE;
ALTER TABLE rank.career_snapshot ADD CONSTRAINT career_snapshot_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES players.social_account(id) ON DELETE CASCADE;
ALTER TABLE tournament.bracket_encounter ADD CONSTRAINT fk_bracket_stage_item FOREIGN KEY (stage_item_id, stage_id) REFERENCES tournament.stage_item(id, stage_id) ON DELETE SET NULL (stage_item_id) DEFERRABLE;
ALTER TABLE tournament.stage_round_schedule ADD CONSTRAINT stage_round_schedule_stage_id_fkey FOREIGN KEY (stage_id) REFERENCES tournament.stage(id) ON DELETE CASCADE;
ALTER TABLE stats.recap_profile ADD CONSTRAINT recap_profile_year_fkey FOREIGN KEY (year) REFERENCES stats.recap_season(year) ON DELETE CASCADE;
ALTER TABLE stats.recap_invitation ADD CONSTRAINT recap_invitation_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE stats.recap_invitation ADD CONSTRAINT recap_invitation_year_fkey FOREIGN KEY (year) REFERENCES stats.recap_season(year) ON DELETE CASCADE;
ALTER TABLE stats.recap_share ADD CONSTRAINT recap_share_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE stats.recap_share ADD CONSTRAINT recap_share_year_fkey FOREIGN KEY (year) REFERENCES stats.recap_season(year) ON DELETE CASCADE;
ALTER TABLE stats.recap_share ADD CONSTRAINT recap_share_player_id_fkey FOREIGN KEY (player_id) REFERENCES players."user"(id) ON DELETE CASCADE;
ALTER TABLE tournament.tournament_sponsor ADD CONSTRAINT tournament_sponsor_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.prediction ADD CONSTRAINT prediction_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE tournament.prediction ADD CONSTRAINT prediction_auth_user_id_fkey FOREIGN KEY (auth_user_id) REFERENCES auth."user"(id) ON DELETE CASCADE;
ALTER TABLE tournament.prediction ADD CONSTRAINT prediction_team_id_fkey FOREIGN KEY (team_id) REFERENCES tournament.team(id) ON DELETE CASCADE;
ALTER TABLE stats.match_line ADD CONSTRAINT fk_match_line_team FOREIGN KEY (match_id, encounter_team_id) REFERENCES stats.match_team(match_id, encounter_team_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.match_line ADD CONSTRAINT fk_match_line_player FOREIGN KEY (match_id, workspace_member_id) REFERENCES stats.match_player(match_id, workspace_member_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.match_line ADD CONSTRAINT fk_match_line_entity FOREIGN KEY (entity_id, entity_kind) REFERENCES catalog.entity(id, kind) ON DELETE RESTRICT;
ALTER TABLE stats.round_line ADD CONSTRAINT fk_round_line_team FOREIGN KEY (match_id, encounter_team_id) REFERENCES stats.match_team(match_id, encounter_team_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.round_line ADD CONSTRAINT fk_round_line_player FOREIGN KEY (match_id, workspace_member_id) REFERENCES stats.match_player(match_id, workspace_member_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE stats.round_line ADD CONSTRAINT fk_round_line_entity FOREIGN KEY (entity_id, entity_kind) REFERENCES catalog.entity(id, kind) ON DELETE RESTRICT;
ALTER TABLE rank.play_session ADD CONSTRAINT play_session_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES players.social_account(id) ON DELETE CASCADE;
ALTER TABLE players.favorite_event ADD CONSTRAINT favorite_event_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE players.favorite_event ADD CONSTRAINT favorite_event_player_id_fkey FOREIGN KEY (player_id) REFERENCES players."user"(id) ON DELETE CASCADE;
ALTER TABLE stream.cast_state ADD CONSTRAINT cast_state_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE stream.cast_state ADD CONSTRAINT cast_state_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE SET NULL;
ALTER TABLE stream.cast_state ADD CONSTRAINT cast_state_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE SET NULL;
ALTER TABLE stream.cast_state ADD CONSTRAINT cast_state_next_encounter_id_fkey FOREIGN KEY (next_encounter_id) REFERENCES encounter.encounter(id) ON DELETE SET NULL;
ALTER TABLE stream.cast_match ADD CONSTRAINT cast_match_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE stream.cast_match ADD CONSTRAINT cast_match_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE stream.cast_match ADD CONSTRAINT cast_match_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE stream.cast_style ADD CONSTRAINT cast_style_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE stream.cast_tournament_style ADD CONSTRAINT cast_tournament_style_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE stream.cast_tournament_style ADD CONSTRAINT cast_tournament_style_style_id_fkey FOREIGN KEY (style_id) REFERENCES stream.cast_style(id) ON DELETE CASCADE;
ALTER TABLE stream.cast_asset ADD CONSTRAINT cast_asset_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE stream.cast_moment ADD CONSTRAINT cast_moment_encounter_id_fkey FOREIGN KEY (encounter_id) REFERENCES encounter.encounter(id) ON DELETE CASCADE;
ALTER TABLE stream.cast_moment ADD CONSTRAINT cast_moment_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES public.workspace(id) ON DELETE CASCADE;
ALTER TABLE analytics.tournament_odds ADD CONSTRAINT tournament_odds_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
ALTER TABLE analytics.tournament_odds_step ADD CONSTRAINT tournament_odds_step_tournament_id_fkey FOREIGN KEY (tournament_id) REFERENCES tournament.tournament(id) ON DELETE CASCADE;
"""

# Ids are explicit, as other rows and code refer to them, and each sequence goes on from where the old chain left it.
SEED = r"""
INSERT INTO auth.permissions (id, name, resource, action, description) VALUES
    (1, 'custom_game.read', 'custom_game', 'read', 'custom_game.read'),
    (2, 'custom_game.create', 'custom_game', 'create', 'custom_game.create'),
    (3, 'custom_game.update', 'custom_game', 'update', 'custom_game.update'),
    (4, 'custom_game.delete', 'custom_game', 'delete', 'custom_game.delete'),
    (5, 'match.result', 'match', 'result', 'Enter and correct encounter results'),
    (6, 'registration.roles', 'registration', 'roles', 'Edit a registration''s roles and ranks');

INSERT INTO catalog.discipline (code, name) VALUES
    ('deadlock', 'Deadlock'),
    ('lol', 'League of Legends'),
    ('marvel_rivals', 'Marvel Rivals'),
    ('overwatch', 'Overwatch'),
    ('valorant', 'VALORANT');

-- The report of the statistics transfer, of no rows here. Nothing reads it: it is what the old chain left behind.
INSERT INTO public.audit_log (id, source, action, entity_type, after_json) VALUES
    (1, 'system', 'stats.initial_transfer', 'stats01', '{"stats01_oracle": {"kind": "manifest", "classes": [{"class": "channel", "count": 0, "chunks": 0, "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}, {"class": "alias_ref", "count": 0, "chunks": 0, "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}, {"class": "evaluation_ref", "count": 0, "chunks": 0, "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}, {"class": "override_ref", "count": 0, "chunks": 0, "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}, {"class": "rule_dependency", "count": 0, "chunks": 0, "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}, {"class": "outbox_dependency", "count": 0, "chunks": 0, "sha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"}], "version": 1}}');

INSERT INTO public.settings (id, "key", value) VALUES
    (1, 'lol.rank_collection', '{"enabled": false, "interval_seconds": 21600, "batch_size": 50, "rate_limit_per_minute": 50, "scope": "all", "auto_pace": true, "jitter_fraction": 0.15, "max_per_tick": null, "extra_accounts_per_registration": 0, "max_consecutive_failures": 5, "backoff_base_seconds": 60}'),
    (2, 'deadlock.rank_collection', '{"enabled": true, "interval_seconds": 21600, "batch_size": 1000, "scope": "all", "auto_pace": true, "jitter_fraction": 0.15, "max_per_tick": null, "extra_accounts_per_registration": 0, "max_consecutive_failures": 5, "backoff_base_seconds": 60}'),
    (3, 'marvel_rivals.rank_collection', '{"enabled": true, "interval_seconds": 21600, "batch_size": 50, "rate_limit_per_minute": 15, "scope": "registrations_only", "auto_pace": true, "jitter_fraction": 0.15, "max_per_tick": null, "extra_accounts_per_registration": 0, "max_consecutive_failures": 5, "backoff_base_seconds": 60}');

INSERT INTO quota.operation (id, slug, cost, description) VALUES
    (1, 'balancer.job', 1, NULL),
    (2, 'balancer.balance_export', 3, 'Materializes a balance into tournament teams, players and standings'),
    (3, 'balancer.balance_ranks_export', 3, 'Rewrites tournament.player ranks from a saved balance'),
    (4, 'balancer.teams_import', 2, 'Imports a multi-MB team payload and rewrites the roster'),
    (5, 'balancer.teams_export', 2, 'Materializes every complete registered team'),
    (6, 'stats.logs.upload', 1, 'Stores an uploaded match log and queues its parse'),
    (7, 'stats.logs.process_tournament', 5, 'Re-parses every log of one tournament'),
    (8, 'parser.ach.import', 5, 'Imports portable achievement rules, S3 and DB writes per rule'),
    (9, 'parser.ach.export', 2, 'Exports achievement rules'),
    (10, 'parser.ach.lib_import', 5, 'Imports the achievement library'),
    (11, 'parser.ach.calculate', 3, 'Recomputes achievements for a workspace'),
    (12, 'parser.ach.calculate_tournament', 2, 'Recomputes achievements for one tournament'),
    (13, 'tournament.challonge_import', 5, 'Imports a bracket from Challonge, spends their API quota'),
    (14, 'tournament.challonge_export', 5, 'Pushes a bracket to Challonge, spends their API quota'),
    (15, 'tournament.sheet_sync', 3, 'Syncs a registration Google Sheet'),
    (16, 'tournament.sheet_players_export', 2, 'Exports registered players to a Google Sheet'),
    (19, 'analytics.recalculate', 5, 'Recomputes analytics for a tournament'),
    (20, 'app.assets.upload', 1, 'Stores a workspace asset'),
    (21, 'app.workspace_icon_upload', 1, 'Stores a workspace icon'),
    (22, 'stream.repoll', 3, 'Re-polls every live tournament against the shared Helix bucket');

INSERT INTO quota.plan (id, slug, title) VALUES
    (1, 'unverified', 'Unverified workspace'),
    (2, 'verified', 'Verified workspace'),
    (3, 'trusted', 'Trusted workspace'),
    (4, 'default', 'No workspace in the request');

INSERT INTO registration.status (id, scope, slug, kind, icon_slug, icon_color, name, description) VALUES
    (1, 'registration', 'pending', 'builtin', 'Clock', '#f59e0b', 'Pending', 'Waiting for moderator review.'),
    (2, 'registration', 'approved', 'builtin', 'CheckCircle2', '#10b981', 'Approved', 'Registration approved.'),
    (3, 'registration', 'rejected', 'builtin', 'XCircle', '#ef4444', 'Rejected', 'Registration rejected.'),
    (4, 'registration', 'withdrawn', 'builtin', 'Undo2', '#94a3b8', 'Withdrawn', 'Registration withdrawn by participant or admin.'),
    (5, 'registration', 'banned', 'builtin', 'ShieldBan', '#ef4444', 'Banned', 'Registration blocked.'),
    (6, 'registration', 'insufficient_data', 'builtin', 'AlertTriangle', '#f97316', 'Incomplete', 'Registration data is incomplete.'),
    (7, 'balancer', 'not_in_balancer', 'builtin', 'MinusCircle', '#94a3b8', 'Not Added', 'Registration has not been added to the balancer pool yet.'),
    (8, 'balancer', 'incomplete', 'builtin', 'AlertTriangle', '#f97316', 'Incomplete', 'Registration needs role or rank fixes before balancing.'),
    (9, 'balancer', 'ready', 'builtin', 'CheckCircle2', '#10b981', 'Ready', 'Registration is ready for the balancer pool.'),
    (10, 'balancer', 'excluded', 'builtin', 'ShieldOff', '#ef4444', 'Excluded', 'Manually removed from the balancer pool after being added.');

INSERT INTO catalog.role_dimension (id, discipline, code, name, selection_mode, rated) VALUES
    (1, 'overwatch', 'player_role', 'Role', 'single', true);

INSERT INTO quota.plan_limit (plan_id, scope, requests_per_minute, heavy_per_day, concurrent_heavy, max_upload_bytes, max_items_per_request) VALUES
    (1, 'key', 60, 100, 2, 10485760, 500),
    (1, 'session', 120, 500, 3, 26214400, 1000),
    (2, 'key', 60, 100, 2, 10485760, 500),
    (2, 'session', 120, 500, 3, 26214400, 1000),
    (3, 'key', 60, 100, 2, 10485760, 500),
    (3, 'session', 120, 500, 3, 26214400, 1000),
    (4, 'key', 60, 100, 2, 10485760, 500),
    (4, 'session', 120, 500, 3, 26214400, 1000);

INSERT INTO stats.event_type (id, discipline, code, name) OVERRIDING SYSTEM VALUE VALUES
    (1, 'overwatch', 'kill', 'Kill'),
    (2, 'overwatch', 'offensive_assist', 'Offensive assist'),
    (3, 'overwatch', 'defensive_assist', 'Defensive assist'),
    (4, 'overwatch', 'ultimate_charged', 'Ultimate charged'),
    (5, 'overwatch', 'ultimate_start', 'Ultimate start'),
    (6, 'overwatch', 'ultimate_end', 'Ultimate end'),
    (7, 'overwatch', 'hero_swap', 'Hero swap'),
    (8, 'overwatch', 'mercy_rez', 'Mercy resurrection'),
    (9, 'overwatch', 'echo_duplicate_start', 'Echo duplicate start'),
    (10, 'overwatch', 'echo_duplicate_end', 'Echo duplicate end');

-- The trigger fills ``slot`` in the order of these rows, and stored matches rely on it.
INSERT INTO stats.stat_def (id, discipline, code, name, value_format, aggregation, stat_group, sort_order) OVERRIDING SYSTEM VALUE VALUES
    (1, 'overwatch', 'eliminations', 'Eliminations', 'integer', 'sum', NULL, 0),
    (2, 'overwatch', 'final_blows', 'Final blows', 'integer', 'sum', NULL, 1),
    (3, 'overwatch', 'deaths', 'Deaths', 'integer', 'sum', NULL, 2),
    (4, 'overwatch', 'all_damage_dealt', 'All damage dealt', 'decimal', 'sum', NULL, 3),
    (5, 'overwatch', 'barrier_damage_dealt', 'Barrier damage dealt', 'decimal', 'sum', NULL, 4),
    (6, 'overwatch', 'hero_damage_dealt', 'Hero damage dealt', 'decimal', 'sum', NULL, 5),
    (7, 'overwatch', 'healing_dealt', 'Healing dealt', 'decimal', 'sum', NULL, 6),
    (8, 'overwatch', 'healing_received', 'Healing received', 'decimal', 'sum', NULL, 7),
    (9, 'overwatch', 'self_healing', 'Self healing', 'decimal', 'sum', NULL, 8),
    (10, 'overwatch', 'damage_taken', 'Damage taken', 'decimal', 'sum', NULL, 9),
    (11, 'overwatch', 'damage_blocked', 'Damage blocked', 'decimal', 'sum', NULL, 10),
    (12, 'overwatch', 'defensive_assists', 'Defensive assists', 'integer', 'sum', NULL, 11),
    (13, 'overwatch', 'offensive_assists', 'Offensive assists', 'integer', 'sum', NULL, 12),
    (14, 'overwatch', 'ultimates_earned', 'Ultimates earned', 'integer', 'sum', NULL, 13),
    (15, 'overwatch', 'ultimates_used', 'Ultimates used', 'integer', 'sum', NULL, 14),
    (16, 'overwatch', 'multikill_best', 'Best multikill', 'integer', 'max', NULL, 15),
    (17, 'overwatch', 'multikills', 'Multikills', 'integer', 'sum', NULL, 16),
    (18, 'overwatch', 'solo_kills', 'Solo kills', 'integer', 'sum', NULL, 17),
    (19, 'overwatch', 'objective_kills', 'Objective kills', 'integer', 'sum', NULL, 18),
    (20, 'overwatch', 'environmental_kills', 'Environmental kills', 'integer', 'sum', NULL, 19),
    (21, 'overwatch', 'environmental_deaths', 'Environmental deaths', 'integer', 'sum', NULL, 20),
    (22, 'overwatch', 'critical_hits', 'Critical hits', 'integer', 'sum', NULL, 21),
    (23, 'overwatch', 'critical_hit_accuracy', 'Critical hit accuracy', 'percent', 'avg', NULL, 22),
    (24, 'overwatch', 'scoped_accuracy', 'Scoped accuracy', 'percent', 'avg', NULL, 23),
    (25, 'overwatch', 'scoped_critical_hit_accuracy', 'Scoped critical hit accuracy', 'percent', 'avg', NULL, 24),
    (26, 'overwatch', 'scoped_critical_hit_kills', 'Scoped critical hit kills', 'integer', 'sum', NULL, 25),
    (27, 'overwatch', 'shots_fired', 'Shots fired', 'integer', 'sum', NULL, 26),
    (28, 'overwatch', 'shots_hit', 'Shots hit', 'integer', 'sum', NULL, 27),
    (29, 'overwatch', 'shots_missed', 'Shots missed', 'integer', 'sum', NULL, 28),
    (30, 'overwatch', 'scoped_shots_fired', 'Scoped shots fired', 'integer', 'sum', NULL, 29),
    (31, 'overwatch', 'scoped_shots_hit', 'Scoped shots hit', 'integer', 'sum', NULL, 30),
    (32, 'overwatch', 'weapon_accuracy', 'Weapon accuracy', 'percent', 'avg', NULL, 31),
    (33, 'overwatch', 'hero_time_played', 'Hero time played', 'duration', 'sum', NULL, 32),
    (34, 'overwatch', 'first_picks', 'First picks', 'integer', 'sum', NULL, 33),
    (35, 'overwatch', 'first_deaths', 'First deaths', 'integer', 'sum', NULL, 34),
    (36, 'overwatch', 'ultimate_kills', 'Ultimate kills', 'integer', 'sum', NULL, 35),
    (37, 'overwatch', 'support_kills', 'Support kills', 'integer', 'sum', NULL, 36),
    (38, 'overwatch', 'performance', 'Performance rank', 'integer', 'avg', NULL, 37),
    (39, 'overwatch', 'performance_points', 'Performance points', 'decimal', 'avg', NULL, 38),
    (40, 'overwatch', 'kd', 'Kills / deaths', 'decimal', 'avg', NULL, 39),
    (41, 'overwatch', 'kda', 'Kills and assists / deaths', 'decimal', 'avg', NULL, 40),
    (42, 'overwatch', 'damage_delta', 'Damage delta', 'decimal', 'sum', NULL, 41),
    (43, 'overwatch', 'fbe', 'Final blows / eliminations', 'decimal', 'avg', NULL, 42),
    (44, 'overwatch', 'damage_fb', 'Damage / final blow', 'decimal', 'avg', NULL, 43),
    (45, 'overwatch', 'assists', 'Assists', 'integer', 'sum', NULL, 44),
    (46, 'overwatch', 'impact_points', 'Impact points', 'decimal', 'avg', NULL, 45),
    (47, 'overwatch', 'impact_rank', 'Impact rank', 'integer', 'avg', NULL, 46),
    (48, 'overwatch', 'overperformance_score', 'Overperformance score', 'decimal', 'avg', NULL, 47),
    (49, 'overwatch', 'score', 'Score', 'integer', 'sum', 'team', 48),
    (50, 'overwatch', 'fight_swing', 'Decisive kills', 'decimal', 'sum', 'impact', 68),
    (51, 'overwatch', 'contrib_fight_swing', 'Impact: decisive kills', 'decimal', 'avg', 'impact', 69);

INSERT INTO catalog.role (id, dimension_id, code, name, sort_order) VALUES
    (1, 1, 'tank', 'Tank', 0),
    (2, 1, 'damage', 'Damage', 1),
    (3, 1, 'support', 'Support', 2);

SELECT setval('auth.permissions_id_seq', 6);
SELECT setval('catalog.entity_id_seq', 1);
SELECT setval('catalog.role_dimension_id_seq', 1);
SELECT setval('catalog.role_id_seq', 3);
SELECT setval('public.audit_log_id_seq', 1);
SELECT setval('public.settings_id_seq', 3);
SELECT setval('quota.operation_id_seq', 22);
SELECT setval('quota.plan_id_seq', 4);
SELECT setval('registration.status_id_seq', 10);
SELECT setval('stats.event_type_id_seq', 10);
SELECT setval('stats.stat_def_id_seq', 51);
"""


def upgrade() -> None:
    for statements in (SCHEMA, FOREIGN_KEYS, SEED):
        # Without parameters psycopg reads no ``%`` in it and takes many statements at once.
        op.get_bind().exec_driver_sql(statements, execution_options={"no_parameters": True})


def downgrade() -> None:
    raise NotImplementedError("the baseline has no downgrade: drop the database instead")
