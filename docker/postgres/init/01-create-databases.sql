-- Runs once, when the data volume is empty (first start, or after "docker compose down -v").
-- Each app creates its own tables when it starts.
CREATE DATABASE trade_desk_livelab;   -- pw-live-lab-framework/practice-app-v2
CREATE DATABASE trade_desk_agents;    -- later: pw-live-lab-agents/practice-app-v2
-- pw-cucumber-framework/practice-app is reserved for a separate MySQL setup, so it has no database here.
