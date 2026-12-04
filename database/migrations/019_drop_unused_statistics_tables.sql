-- model_statistics and system_health were created by the original schema but
-- no runtime code has read or written them since the observability services
-- were consolidated. Dropping a table also drops its indexes.
DROP TABLE IF EXISTS model_statistics;
DROP TABLE IF EXISTS system_health;
