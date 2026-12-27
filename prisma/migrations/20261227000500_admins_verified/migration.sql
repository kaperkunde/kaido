-- Every "User" is an admin, let in by the setup token or an invitation. While
-- unverified, their first sign-in link by email would delete their password.
-- Reporters have tables of their own and are not touched.

UPDATE "User" SET "emailVerified" = true WHERE NOT "emailVerified";
