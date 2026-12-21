# Migrations

`npm run migrate` applies every `.sql` file in this folder that is not yet
listed in the `schema_migrations` table, in filename order, each in its own
transaction, and records it by its full filename.

- The number prefix is only an ordering key. Numbers do not have to be
  contiguous, and gaps (for example, there is no `003` or `004`) are expected:
  some numbers were used on branches that never landed.
- Never rename or renumber a file that has been applied anywhere: the runner
  would treat the new name as a new migration and run it again.
- Add a new migration with the next number above the highest one, zero-padded
  to three digits (for example `010_add_something.sql`).
