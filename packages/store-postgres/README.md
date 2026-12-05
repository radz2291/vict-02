# VICT PostgreSQL stores: CF02 Stage 0 candidate

The existing PostgreSQL store remains the default. The recovered VHOST-013 indexed store is opt-in via
`createIndexedPostgresStores`, and its deployment or migration is not part of Stage 0.
The operator subpath retains the archived local qualification helpers.
The candidate is private; it must not replace any existing release or connect to a live database.
This combined build is not the historical VHOST-013 archive. See the emitted provenance for source and file digests.
