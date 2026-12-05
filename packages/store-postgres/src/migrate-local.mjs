#!/usr/bin/env node
import { installedOracle } from './candidate.mjs';
import { runMigrationCLI } from './indexed/migration-cli.mjs';

await runMigrationCLI(installedOracle, process.argv.slice(2));
